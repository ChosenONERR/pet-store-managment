// A dry cart trial: no payment channel, merchant credentials, public relay or cashier.
const {createHash}=require("node:crypto");
const sha=s=>createHash("sha256").update(s).digest("hex");
const denied={denied:true};
const table="checkout_p5_cart_trial01";
const target="checkoutP5CartPrivate01";
const triggerName="P5CartCheck01";

exports.run=async(p,event,context,cloud,now=Date.now,hostEnv=process.env.TCB_ENV||process.env.SCF_NAMESPACE)=>{
  const {role,env,appid,start,owner}=p;
  const until=start+7200000;
  // Leave time for the longest function invocation to finish inside the window.
  const active=()=>Number.isSafeInteger(start)&&now()>=start&&now()<until-30000;
  if(!active())return {expired:true};
  if(!event||!["order","timer","private"].includes(role)||!/^wx[a-f0-9]{16}$/.test(appid)||
    !/^[a-f0-9]{64}$/.test(owner))return denied;
  const wx=cloud.getWXContext();
  // wx-server-sdk returns {} when WX_CONTEXT_KEYS is absent on a server call.
  if(role==="order"?wx?.ENV!==env:hostEnv!==env||(wx?.ENV!==undefined&&wx.ENV!==env))return denied;
  if(role==="timer"&&wx?.OPENID)return denied;
  const {orderEntry,timerEntry,privateEntry}=await import("./checkout_p5_cart_access.mjs");
  const catalog=Buffer.from(JSON.stringify({version:1,date:new Date(start+28800000).toISOString().slice(0,10),
    tree:[["猫粮",[]]],rows:[{id:"p-"+"1".padStart(39,"0"),name:"验收猫粮",category:"猫粮",paths:["猫粮"],
      spec:"1.5kg",code:"9002",shelf:1,originalPrice:60,discountPrice:49,quantity:8,
      rank:1,group:null,single:true,brand:"样例",thumb:sha("cart-thumb"),gallery:[sha("cart-photo")]}]}));
  const policy={appid,env,mchid:"0000000000",collection:table,access:"members",members:[owner],
    maxAge:7200000,maxDue:39200,updatedAt:start,revision:sha(catalog)};
  let phase="handoff";
  const host={cloud,policy,now,triggerName,forward:async data=>{
    if(!active())throw Error("expired");
    phase="forward";
    let packet;
    try{packet=await cloud.callFunction({name:target,data:{cartRequest:data}});}
    catch(e){
      if(role!=="timer")throw e;
      const code=Number(e?.errCode??e?.code);
      phase=Number.isSafeInteger(code)?"forward:"+code:"forward";
      throw e;
    }
    if(!active())throw Error("expired");
    phase="reply";
    return {...packet,requestId:packet.requestID??packet.requestId};
  }};
  if(role==="order"){
    // Only project business fields; identity still comes from both WX contexts.
    const {action,envName}=event;
    if(!Object.hasOwn(event,"action")||!["preview","submit","resolve"].includes(action)||
      (envName!==undefined&&envName!==env)||
      ["_action","owner","openid","payer","appid","mchid","amount","due","price","status",
        "payment","refund","grant","cartRequest","transaction_id","out_trade_no",
        action==="preview"?"key":"lines"].some(k=>Object.hasOwn(event,k)))return denied;
    const field=action==="preview"?"lines":"key";
    if(!Object.hasOwn(event,field))return denied;
    return orderEntry(host)({action,[field]:event[field]},context);
  }
  if(role==="timer"){
    if(event.Type!=="Timer"||!p.names.includes(event.TriggerName))return denied;
    try{return await timerEntry(host)({Type:"Timer",TriggerName:triggerName});}
    catch{return {unavailable:true,phase};}
  }
  if(event.envName!==undefined&&event.envName!==env)return denied;
  event=event.cartRequest;
  if(!["cart_customer","cart_timer"].includes(event?._action))return denied;
  const {cartOrderService}=await import("./checkout_p5_cart_order.mjs");
  const service=cartOrderService({policy,cloud,now,allowOrders:active,readCatalog:async()=>catalog});
  const result=await privateEntry(host,{
    delegated:async request=>{
      if(!active())return denied;
      const result=await service.delegated(request);
      if(!active()||result.launch)return denied;
      return {...result,trial:true,paymentEnabled:false};
    },
    timer:async()=>{
      phase="read";
      if(!active())return denied;
      const db=cloud.database({throwOnNotFound:false});
      // There are no merchant attempts in this trial. Check existing unpaid
      // orders only, never write a payment result or change a customer's order.
      const {data}=await db.collection(table).where({kind:"order","value.appid":appid,
        "value.mchid":policy.mchid,"value.status":"pending","value.attempted":false}).limit(10).get();
      const checked=await db.runTransaction(async tx=>{
        phase="commit";
        if(!active())throw Error("expired");
        const col=tx.collection(table);
        for(const row of data){
          const {data:record}=await col.doc(row._id).get();
          const o=record?.value;
          if(record?.kind!=="order"||record.key!==o?.out_trade_no||o.openid!==owner||
            o.appid!==appid||o.mchid!==policy.mchid||o.status!=="pending"||o.attempted!==false||
            o.currency!=="CNY"||o.due!==o.bill.due||o.due<=0||o.due>policy.maxDue||
            o.transaction_id||o.confirmation||o.refund)throw Error("order");
        }
        if(!active())throw Error("expired");
        await col.doc("cart_trial_heartbeat").set({data:{kind:"heartbeat",start,at:now(),checked:data.length}});
        return data.length;
      });
      return {checked};
    }
  })(event);
  return result?.unavailable&&event._action==="cart_timer"?{unavailable:true,phase}:result;
};

exports.main=async(event,context)=>{
  try{
    const cloud=require("wx-server-sdk");
    cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
    return await exports.run(require("./policy.json"),event,context,cloud);
  }catch{return {unavailable:true,phase:"entry"};}
};
