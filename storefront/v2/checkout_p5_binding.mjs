// Host-only single order. No network defaults: the host must authenticate the
// service channel, the payer binding and forwarded callback source independently.
import {caller} from "./shelf_caller.cjs";
import {reconcilePayment,reconcileRefund} from "./checkout_p5_reconcile.mjs";

const denied={denied:true};
export function bindCheckout({policy,store,channel,checkOrder,now=Date.now}){
  const {appid,mchid,env,owner,orderId}=policy;
  if(![appid,mchid,env,owner,orderId].every(x=>typeof x==="string"&&x.trim())||
    !/^[a-f0-9]{64}$/.test(owner)||!/^[-_a-zA-Z0-9]{6,32}$/.test(orderId))
    throw Error("缺少固定商户、验收身份或锁单");
  async function read(){
    const r=await store.read();
    if(r?.appid!==appid||r.mchid!==mchid||r.out_trade_no!==orderId||
      r.due!==1||r.currency!=="CNY"||r.review||!Number.isSafeInteger(r.rev)||
      !Number.isSafeInteger(r.until)||typeof r.openid!=="string"||!r.openid.trim())return null;
    return structuredClone(r);
  }
  async function customer(cloud,context,event){
    if(!event||Object.keys(event).join()!=="op"||!["start","check"].includes(event.op))return denied;
    const wx=cloud.getWXContext();
    if(wx?.ENV!==env||caller({appid,env,access:"members",members:[owner]},
      {getWXContext:()=>wx},context)!==owner)return denied;
    const r=await read();
    if(!r||r.openid!==wx.OPENID)return denied;
    if(checkOrder&&(event.op==="check"||r.attempted||r.status==="paid"))return checkOrder(r.openid);
    if(event.op==="check")return {state:r.refund?.status??r.status};
    if(r.status!=="pending"||r.attempted||r.until<=now()||!channel?.openBoundSession)return denied;
    // The channel must establish this identity BEFORE any merchant request.
    const session=await channel.openBoundSession({appid,env,mchid,subject:owner,orderId});
    if(!session||session.appid!==appid||session.mchid!==mchid||session.openid!==r.openid||
      session.orderId!==orderId||session.env!==env||typeof session.start!=="function")return denied;
    const current=await read();
    if(!current||current.rev!==r.rev||current.openid!==r.openid||current.until<=now())return denied;
    if(await store.replace(r.rev,{...r,rev:r.rev+1,attempted:true,next:now()+10000,checks:0})!==true)
      return denied;
    const checking={state:"checking"};
    try{
      if(now()>=r.until)return checking;
      const result=await session.start({method:"POST",path:"/wx-pay/wxpay_order",
        data:{description:"门店自提验收",out_trade_no:orderId,amount:{total:1,currency:"CNY"}}});
      if(result?.statusCode!==200||result.data?.code!==0||(await read())?.rev!==r.rev+1||now()>=r.until)
        return checking;
      const {timeStamp,nonceStr,package:pkg,signType,paySign}=result.data.data;
      if(typeof timeStamp!=="string"||!/^\d{10}$/.test(timeStamp)||typeof nonceStr!=="string"||
        !nonceStr.trim()||nonceStr.length>32||typeof pkg!=="string"||!/^prepay_id=[\w-]{1,64}$/.test(pkg)||
        signType!=="RSA"||typeof paySign!=="string"||!paySign.trim())return checking;
      return {state:"launch",launch:{timeStamp,nonceStr,package:pkg,signType,paySign}};
    }catch{return checking;}
  }
  async function callback(kind,packet){
    if(!["payment","refund"].includes(kind)||!channel?.verifyForward)return false;
    let q;
    try{q=await channel.verifyForward(kind,packet);}catch{return false;}
    if(!q||q.out_trade_no!==orderId||q.mchid!==mchid)return false;
    const r=await read();
    if(!r||!Number.isSafeInteger(r.next))return false;
    const time=now();
    if(kind==="payment"){
      if(!r.attempted||r.status!=="pending"||q.amount?.total!==1||
        reconcilePayment(r,q,time).action!=="pay_and_redeem")return false;
    }else{
      if(r.refund?.status!=="processing"||q.refund_status!=="SUCCESS"||
        reconcileRefund(r,r.refund,{...q,status:q.refund_status}).action!=="record_refund")return false;
    }
    // Never acknowledge money here. Only move a pending query forward.
    if(r.next<=time)return true;
    return (await store.replace(r.rev,{...r,next:time,rev:r.rev+1}))===true;
  }
  return {customer,callback};
}
