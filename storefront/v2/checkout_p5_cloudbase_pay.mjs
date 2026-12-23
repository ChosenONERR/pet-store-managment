// Server only. The existing pay-common function owns all merchant credentials.
// Host configuration is not event data. No HTTP endpoint or automatic activation.
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {isDeepStrictEqual} from "node:util";
import {verifiedBody} from "./checkout_p5_wechat.mjs";
import {caller} from "./shelf_caller.cjs";
import {connectCheckout} from "./checkout_p5_connector.mjs";
import {gatewayStore} from "./checkout_p5_gateway_store.mjs";
import {paymentGateway} from "./checkout_p5_gateway.mjs";
import {authorizeCall,privatePrepay,prepayAllowed} from "./checkout_p5_prepay.mjs";
import {authorizeRefundCall,privateRefund,refundAllowed} from "./checkout_p5_refund.mjs";

const require=createRequire(import.meta.url);
const order="/wx-pay/wxpay_order",query="/wx-pay/wxpay_query_order_by_out_trade_no";
const refund="/wx-pay/wxpay_refund",refundQuery="/wx-pay/wxpay_refund_query";
const denied={denied:true};
const actions=new Map([[order,"wxpay_order"],[query,"wxpay_query_order_by_out_trade_no"],
  [refund,"wxpay_refund"],[refundQuery,"wxpay_refund_query"]]);

// pay-common wraps the SDK's {status,data}. The SDK transforms a prepay_id into
// launch arguments; all other successful payloads must match the signed JSON.
function unpack(result,path,appid,platform,now){
  const sdk=result?.data,body=sdk?.proof?.body,data=sdk?.data;
  if(result?.code!==0||sdk?.status!==200||sdk.error||sdk.errRaw||
    !data||typeof data!=="object"||Array.isArray(data)||typeof body!=="string"||body.length>350000)return null;
  const raw=Buffer.from(body,"base64");
  if(!raw.length||raw.toString("base64")!==body)return null;
  const original=verifiedBody({raw,headers:sdk.proof.headers},platform,now);
  if(path===order){
    if(data.appId!==appid||typeof original?.prepay_id!=="string"||
      data.package!=="prepay_id="+original.prepay_id)return null;
  }else if(!isDeepStrictEqual(original,data))return null;
  return {statusCode:200,data:{code:0,data}};
}

export function wechatOrder({policy,collection,cloud,platformKey,now=Date.now,
  allowOrder=()=>false,allowRefund=()=>false,init=options=>require("@cloudbase/js-sdk").init(options)}){
  const {appid,mchid,env,orderId,batch,owner,payFunction,until,routesVerified}=policy;
  if(![appid,mchid,env,orderId,batch,owner,payFunction].every(v=>typeof v==="string")||
    !/^wx[a-f0-9]{16}$/.test(appid)||!/^\d{10}$/.test(mchid)||!/^[-a-z0-9]{4,64}$/.test(env)||
    !/^[a-f0-9]{32}$/.test(orderId)||!/^[a-f0-9]{64}$/.test(owner)||
    !/^[A-Za-z][A-Za-z0-9_-]{0,58}[A-Za-z0-9]$/.test(payFunction)||
    payFunction==="checkoutP5WechatOrder"||!Number.isSafeInteger(until))
    throw Error("支付接入范围不完整");

  const pinned={batch,id:orderId,appid,mchid,buyer:owner};
  const platform={serial:platformKey?.serial,publicKey:platformKey?.publicKey};
  const keyBound=typeof platform.serial==="string"&&!!platform.serial.trim()&&
    platform.publicKey?.type==="public"&&platform.publicKey.asymmetricKeyType==="rsa"&&
    platform.publicKey.asymmetricKeyDetails?.modulusLength===2048;
  const ready=routesVerified===true&&keyBound;
  const noticeOnly=policy.noticeOnly===true&&routesVerified===false;
  const plan=policy.refundOnly;
  const canStart=()=>!plan&&ready&&until-now()>65000&&until-now()<=900000&&allowOrder()===true&&
    (!policy.prepay||prepayAllowed(policy,actions.get(order),now()));
  const canRefund=()=>ready&&!policy.prepay&&allowRefund()===true&&
    (!plan||refundAllowed(policy,actions.get(refund),now()));
  const canLookup=()=>!plan||refundAllowed(policy,actions.get(refundQuery),now());
  // An order can be read after its payment window ends. No new payment then.
  const scoped={where:q=>collection.where({...q,openid:owner,until})};
  const store=gatewayStore(scoped,pinned);
  let app;
  async function send(path,data){
    if(!ready||!actions.has(path))return null;
    if(plan){
      if(![refund,refundQuery].includes(path)||data.out_refund_no!==plan.ref||
        (path===refund&&!canRefund()))return null;
      const grant=await authorizeRefundCall(policy,scoped,actions.get(path),now());
      if(!grant)return null;
      data={grant,out_trade_no:orderId};
    }else if(policy.prepay===true){
      const grant=await authorizeCall(policy,scoped,actions.get(path),now());
      if(!grant||(path===order&&!canStart()))return null;
      data={grant,out_trade_no:orderId,...(path===order?{payer:data.payer}:{})};
    }
    app??=init({env,endPointMode:"GATEWAY"});
    // Use the deployed function's root dispatcher, not an SDK URL override.
    const packet=await app.callFunction({name:payFunction,method:"POST",
      header:{"X-Tcb-Webfn":"true","Content-Type":"application/json"},data:{...data,_action:actions.get(path)}},
      undefined,{timeout:4500,retryOptions:{retries:0}});
    if(packet?.code||(packet?.statusCode!=null&&packet.statusCode!==200)||
      typeof packet?.requestId!=="string"||!packet.requestId.trim())return null;
    const result=typeof packet.result==="string"?JSON.parse(packet.result):packet.result;
    return unpack(result,path,appid,platform,now());
  }

  function transport(openid){
    return async ({method,path,data})=>{
      if(method!=="POST")return null;
      if(path===order&&openid&&data.payer?.openid===openid&&data.out_trade_no===orderId&&
        data.amount.total===1&&data.amount.currency==="CNY"&&canStart()){
        return send(order,{...data,time_expire:new Date(until).toISOString().replace(/\.\d{3}Z$/,"+00:00")});
      }
      if(path===query&&data.out_trade_no===orderId){
        const packet=await send(query,{out_trade_no:orderId});
        const q=packet?.data.data;
        if(!openid&&q?.payer?.openid!=null){
          // Background queries compare the payer with the stored member digest.
          const id=q.payer.openid;
          const digest=typeof id==="string"&&id?createHash("sha256").update([appid,env,id].join(":")).digest("hex"):"";
          return {statusCode:200,data:{code:0,data:{...q,payer:{openid:digest}}}};
        }
        return packet;
      }
      if(openid||![refund,refundQuery].includes(path))return null;
      const r=await store.read();
      if(r.review||r.status!=="paid"||r.refund?.status!=="processing"||r.refund.amount!==1||
        r.refund.transaction_id!==r.transaction_id||r.refund.out_refund_no!==data.out_refund_no)return null;
      if(path===refundQuery){
        const packet=await send(path,{out_refund_no:r.refund.out_refund_no});
        const q=packet?.data.data;
        if(!plan&&((q?.mchid!=null&&q.mchid!==mchid)||(q?.appid!=null&&q.appid!==appid)))return null;
        return packet;
      }
      if(canRefund()&&r.transaction_id===data.transaction_id)
        return send(path,{transaction_id:r.transaction_id,out_refund_no:r.refund.out_refund_no,
          amount:{total:1,refund:1,currency:"CNY"}});
      return null;
    };
  }

  async function customer(input,context,report=()=>{}){
    if(plan)return denied;
    const reject=reason=>{if(input?.op==="status")report(reason);return denied;};
    // The runtime can add metadata. Never forward that envelope or use it as identity.
    if(!input||typeof input!=="object"||Array.isArray(input)||!Object.hasOwn(input,"orderId")||
      !Object.hasOwn(input,"op")||input.orderId!==orderId||!["start","check","status"].includes(input.op)||
      (input.envName!==undefined&&input.envName!==env)||
      ["amount","payer","buyer","openid","released","approved","refund","grant","_action","out_trade_no",
        "appid","mchid","batch","until","notify_url","rev","launchGrant","queryGrant"].some(k=>Object.hasOwn(input,k)))return reject("P5_ENVELOPE");
    const event={op:input.op};
    const wx=cloud.getWXContext(),current={getWXContext:()=>wx};
    if(wx?.ENV!==env)return reject("P5_ENV");
    if(caller({appid,env,access:"members",members:[owner]},current,context)!==owner)return reject("P5_CALLER");
    // Scanning only reads this owner's row. Release must be set by an admin;
    // the phone cannot set it or turn a status refresh into a merchant query.
    if(event.op==="status"){
      if(!policy.prepay)return denied;
      const {data}=await scoped.where({_id:orderId,batch,out_trade_no:orderId,appid,mchid,due:1,currency:"CNY"}).get();
      const r=data[0];
      if(data.length!==1||r.review||r.refund)return reject("P5_ROW");
      if(r.status==="paid"&&r.transaction_id&&r.attempted===true)return {state:"paid"};
      if(r.status!=="pending")return denied;
      if(r.attempted===true)return {state:now()<policy.queryUntil?"checking":"review"};
      if(now()>=until-65000)return {state:"expired"};
      return {state:r.released===true&&r.rev===0&&r.launchGrant===null&&canStart()?"ready":"locked"};
    }
    const approved=policy.prepay?{where:q=>scoped.where({...q,released:true})}:scoped;
    if(policy.prepay&&!canStart()&&event.op==="start")return denied;
    const api=connectCheckout({
      policy:{appid,mchid,env,orderId,batch,owner,buyer:wx.OPENID},
      collection:approved,service:{appid,mchid,env,invokeVerified:transport(wx.OPENID)},
      now,allowOrder:canStart
    });
    const reply=await api.customer(current,context,{op:event.op});
    if(reply.state==="launch"&&(!canStart()||Math.abs(Number(reply.launch.timeStamp)-now()/1000)>300))
      return {state:"checking"};
    return reply;
  }

  const ledger=paymentGateway({store,merchant:{appid,mchid},transport:transport(),enabled:canRefund,now,
    originalRefund:!!plan});
  // Host calls only. A notification is never a payment result. Even an authenticated
  // notification can only prompt a fresh query against this pinned order.
  async function recheck(){
    if(!ready||!canLookup())return denied;
    const r=await store.read();
    if(plan&&!r.refund)return denied;
    return r.refund?ledger.refund():ledger.customer(owner,"check");
  }
  // Called only by paymentCallback after source verification. Keep the durable
  // deadline on the existing order; never wait for another network call to ACK.
  async function enqueue(kind,notice){
    if(!(ready||(noticeOnly&&keyBound))||notice?.out_trade_no!==orderId||notice.mchid!==mchid||
      typeof notice.transaction_id!=="string"||!notice.transaction_id.trim())return false;
    for(let attempt=0;attempt<2;attempt++){
      const r=await store.read();
      if(r.attempted!==true||r.review||!Number.isSafeInteger(r.rev)||r.rev<0)return false;
      if(kind==="payment"&&notice.appid===appid){
        if(r.status==="paid")return notice.transaction_id===r.transaction_id;
        if(r.status!=="pending"||r.refund)return false;
      }else if(kind==="refund"&&r.status==="paid"&&r.refund?.amount===r.due&&
        r.refund.transaction_id===r.transaction_id&&(!r.refund.refund_id||r.refund.refund_id===notice.refund_id)&&
        notice.transaction_id===r.transaction_id&&notice.out_refund_no===r.refund.out_refund_no){
        if(r.refund.status==="refunded")return notice.refund_status==="SUCCESS"&&notice.refund_id===r.refund.refund_id;
        if(r.refund.status!=="processing")return false;
      }else return false;
      if(!Number.isSafeInteger(r.next)||r.next<=0||!Number.isSafeInteger(r.checks)||r.checks<0)return false;
      const time=now();
      if(r.next<=time||await store.expedite(r,time))return true;
    }
    return false;
  }
  return {customer,host:{
    recheck,enqueue,
    async recover(){
      if(!canLookup())return denied;
      if(ready)return ledger.recover();
      if(!noticeOnly)return denied;
      const r=await store.read();
      return r.rev===0&&r.status==="pending"&&!r.attempted&&!r.refund&&!r.review&&r.next==null
        ?{state:"idle",locked:true}:denied;
    },
    refund(approval){
      if(approval?.orderId!==orderId||!canRefund())return denied;
      if(plan&&(approval.approved!==true||approval.amount!==1||approval.ref!==plan.ref||
        approval.transaction_id!==plan.bill.transaction_id))return denied;
      return ledger.refund({...approval});
    }
  }};
}

// The deployment host supplies a dedicated admin-only collection and locked policy.
function runtime(options,cloud=require("wx-server-sdk")){
  cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
  const {collectionName}=options;
  if(!/^checkout_p5_wechat_[a-z0-9]{6,32}$/.test(collectionName))throw Error("未绑定支付订单集合");
  return wechatOrder({...options,cloud,collection:cloud.database().collection(collectionName)});
}

// Bound at cold start by the payment function, never from a callback body.
// No private key or raw payer identity is sent to a second function.
export function wechatNoticeTarget(options,scope,cloud){
  const {policy,now=Date.now,collectionName}=options;
  const {appid,mchid,env,owner,orderId}=policy;
  if(scope.appid!==appid||scope.mchid!==mchid||
    !(policy.routesVerified===true||(policy.noticeOnly===true&&policy.routesVerified===false)))
    throw Error("回调与订单范围不匹配");
  const sdk=cloud??require("wx-server-sdk");
  const {host}=runtime({policy,now,collectionName,platformKey:scope.platformKey},sdk);
  const bindRefund=policy.refundOnly?
    pay=>privateRefund({policy,now,platformKey:scope.platformKey,allowRefund:options.allowRefund,
      request:options.request,collection:sdk.database().collection(collectionName)},pay):undefined;
  const bindPayment=policy.prepay===true&&!policy.noticeOnly?
    pay=>privatePrepay({policy,now,platformKey:scope.platformKey,allowOrder:options.allowOrder,
      request:options.request,collection:sdk.database().collection(collectionName)},pay):undefined;
  return {now,enqueue:host.enqueue,bindPayment,bindRefund,matches(kind,notice){
    const a=notice.amount;
    if(notice.mchid!==mchid||notice.out_trade_no!==orderId||a?.total!==1||a.payer_total!==1||
      (a.currency!=null&&a.currency!=="CNY")||(a.payer_currency!=null&&a.payer_currency!=="CNY"))return false;
    if(kind==="refund")return a.refund===1&&a.payer_refund===1&&
      (notice.appid==null||notice.appid===appid);
    const id=notice.payer?.openid;
    return kind==="payment"&&notice.appid===appid&&notice.trade_type==="JSAPI"&&
      a.currency==="CNY"&&a.payer_currency==="CNY"&&typeof id==="string"&&id.length>0&&
      createHash("sha256").update([appid,env,id].join(":")).digest("hex")===owner;
  }};
}

// Wire only this handler into the customer event function. No generic dispatcher.
export function wechatOrderHandler(options){
  const {customer}=runtime(options);
  return async (event,context)=>{
    try{
      const result=await customer(event,context,reason=>console.info(reason));
      if(event?.op==="status"&&!result.denied)console.info("P5_STATUS_READ");
      return result;
    }catch{
      if(event?.op==="status"){console.info("P5_STATUS_ERROR");return {state:"unavailable"};}
      return {state:"checking"};
    }
  };
}

// Private operator API only. Do not bind this to a client or an event dispatcher.
export function wechatRefundHost(options,cloud){
  if(!options.policy?.refundOnly||options.policy.prepay!==false||typeof options.allowRefund!=="function")
    throw Error("未配置独立退款审批");
  const {host}=runtime({...options,allowOrder:()=>false},cloud);
  return {refund:host.refund,recheck:host.recheck};
}

// Only for a separate, client-denied timer function. Cannot submit or refund.
export function wechatRecoveryHandler(options,cloud){
  const {triggerName}=options;
  if(typeof triggerName!=="string"||!triggerName.trim())throw Error("未绑定补查任务");
  if(options.policy===null){
    // Deployment check only: no ledger, no merchant requests. Never fall back
    // to a caller-provided function, policy, order or trigger.
    const {payFunction,env,until,init=opts=>require("@cloudbase/js-sdk").init(opts)}=options;
    return async event=>{
      if(event?.Type!=="Timer"||event.TriggerName!==triggerName||
        !Number.isSafeInteger(until)||Date.now()>=until)return denied;
      const app=init({env,endPointMode:"GATEWAY"});
      const packet=await app.callFunction({name:payFunction,method:"POST",
        header:{"X-Tcb-Webfn":"true","Content-Type":"application/json"},data:{_action:"p5_locked_status"}},
        undefined,{timeout:4500,retryOptions:{retries:0}});
      const reply=typeof packet?.result==="string"?JSON.parse(packet.result):packet?.result;
      if(packet?.code||!packet?.requestId||!isDeepStrictEqual(reply,
        {code:"P5_LOCKED",order:false,refund:false,query:false}))throw Error("未确认交易关闭");
      return {state:"idle",locked:true};
    };
  }
  const {host}=runtime({...options,allowOrder:()=>false,allowRefund:()=>false},cloud);
  return event=>event?.Type==="Timer"&&event.TriggerName===triggerName?host.recover():denied;
}
