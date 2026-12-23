import {createHash,randomBytes} from "node:crypto";
import {caller} from "./shelf_caller.cjs";

const valid=s=>typeof s==="string"&&/^[a-f0-9]{32}$/.test(s);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const digest=s=>createHash("sha256").update(s).digest("hex");
const denied={denied:true};

export function requestField(action){
  if(action==="pauseCheckout"||action==="resumeCheckout")return "version";
  if(["claimTicket","startTickets","pauseTickets"].includes(action))return "campaignId";
  if(action==="myOrders"||action==="shopOrders"||action==="myTickets")return "offset";
  if(["confirmPickup","refundOrder","refundReturned","recheckPayment"].includes(action))return "orderId";
  if(action==="preview")return "lines";
  if(action==="submit"||action==="resolve")return "key";
}

function parse(event,env){
  if(!event||typeof event!=="object"||Array.isArray(event)||
    (event.envName!==undefined&&event.envName!==env))return null;
  const {action,key,lines}=event;
  const field=requestField(action);
  if(!field||!Object.hasOwn(event,"action")||!Object.hasOwn(event,field)||
    Object.keys(event).some(k=>!["action",field,"userInfo","envName"].includes(k)))return null;
  if(field==="version")return Number.isSafeInteger(event.version)&&event.version>=0?{action,version:event.version}:null;
  if(field==="offset")return Number.isSafeInteger(event.offset)&&event.offset>=0&&event.offset<=100000?
    {action,offset:event.offset}:null;
  if(field==="campaignId")return positive(event.campaignId)?{action,campaignId:event.campaignId}:null;
  if(field==="orderId")return valid(event.orderId)?{action,orderId:event.orderId}:null;
  if(action==="submit"||action==="resolve")return valid(key)?{action,key}:null;
  if(action!=="preview"||!Array.isArray(lines)||!lines.length||lines.length>100)return null;
  const rows=Array.from(lines);
  if(rows.some(r=>!r||typeof r.id!=="string"||!/^p-\d{39}$/.test(r.id)||
    !positive(r.qty)||r.qty>9999||!Object.hasOwn(r,"id")||!Object.hasOwn(r,"qty")||
    Object.keys(r).length!==2)||new Set(rows.map(r=>r.id)).size!==rows.length)return null;
  return {action,lines:rows.map(({id,qty})=>({id,qty})).sort((a,b)=>a.id<b.id?-1:1)};
}

export function customerRequest(policy,cloud,event,context){
  const wx=cloud.getWXContext();
  if(wx?.ENV!==policy.env||policy.access!=="members")return null;
  const owner=caller(policy,{getWXContext:()=>wx},context);
  const input=owner&&parse(event,policy.env);
  if(!input)return null;
  return {owner,input,...(input.action==="submit"?{openid:wx.OPENID}:{})};
}

// One short-lived handoff per normalized request. Only a digest is persisted;
// a newer identical request supersedes an unconsumed one, never a paid order.
async function handoff({policy,cloud,now=Date.now},payload,grant){
  const {appid,mchid,env,collection,revision}=policy;
  if(!/^checkout_p5_cart_[a-z0-9]{6,32}$/.test(collection)||policy.access!=="members")return false;
  const key=digest(JSON.stringify(["handoff",appid,mchid,env,collection,revision,payload])).slice(0,32);
  const issue=grant===undefined;
  const token=issue?randomBytes(32).toString("hex"):grant;
  if(typeof token!=="string"||!/^[a-f0-9]{64}$/.test(token))return false;
  const db=cloud.database({throwOnNotFound:false});
  return db.runTransaction(async tx=>{
    const doc=tx.collection(collection).doc(key);
    const {data}=await doc.get();
    const time=now();
    if(!positive(time)||(data!==null&&data?.kind!=="handoff"))return false;
    if(issue){
      await doc.set({data:{kind:"handoff",digest:digest(token),until:time+6000}});
      return token;
    }
    if(data?.digest!==digest(token)||!positive(data.until)||data.until<=time||data.until>time+6000)return false;
    await doc.set({data:{kind:"handoff",digest:null,until:0}});
    return true;
  });
}

async function dispatch(host,payload){
  const grant=await handoff(host,payload);
  if(!grant)return denied;
  const packet=await host.forward({...payload,grant});
  if(!packet?.requestId||packet.code||(packet.statusCode!=null&&packet.statusCode!==200))
    throw Error("未收到私有端确认");
  const result=typeof packet.result==="string"?JSON.parse(packet.result):packet.result;
  if(!result||typeof result!=="object"||Array.isArray(result))throw Error("私有端应答异常");
  return result;
}

export function orderEntry(host){
  return async(event,context)=>{
    try{
      const request=customerRequest(host.policy,host.cloud,event,context);
      if(!request)return denied;
      return await dispatch(host,{_action:"cart_customer",...request});
    }catch{return {unavailable:true};}
  };
}

export function timerEntry(host){
  return async event=>{
    const {triggerName}=host;
    if(!triggerName||event?.Type!=="Timer"||event.TriggerName!==triggerName)return denied;
    return dispatch(host,{_action:"cart_timer",triggerName});
  };
}

// Never expose this entry to the mini program or the public HTTP gateway.
export function privateEntry(host,backend){
  return async event=>{
    try{
      const {policy,triggerName}=host;
      if(!event||(event.envName!==undefined&&event.envName!==policy.env))return denied;
      if(event._action==="cart_notice")return await backend.notice(event);
      const {_action,grant,owner,openid}=event;
      if(typeof grant!=="string")return denied;
      if(_action==="cart_timer"){
        if(!triggerName||event.triggerName!==triggerName||
          Object.keys(event).some(k=>!["_action","grant","triggerName","envName"].includes(k))||
          !await handoff(host,{_action,triggerName},grant))return denied;
        return await backend.timer({Type:"Timer",TriggerName:triggerName});
      }
      if(_action!=="cart_customer"||policy.access!=="members"||!policy.members.includes(owner)||
        Object.keys(event).some(k=>!["_action","grant","owner","input","openid","envName"].includes(k)))return denied;
      const input=parse(event.input,policy.env);
      if(!input||Object.hasOwn(event.input,"userInfo")||Object.hasOwn(event.input,"envName"))return denied;
      const request={owner,input};
      if(input.action==="submit"){
        if(typeof openid!=="string"||!openid.trim()||
          digest([policy.appid,policy.env,openid].join(":"))!==owner)return denied;
        request.openid=openid;
      }else if(openid!==undefined)return denied;
      if(!await handoff(host,{_action,...request},grant))return denied;
      return await backend.delegated(request);
    }catch{return {unavailable:true};}
  };
}
