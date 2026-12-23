// Server-only, fixed full refund. The host supplies a reconciled bill snapshot;
// neither the original payment release nor a notification is refund approval.
import {createHash,randomBytes} from "node:crypto";
import {attachPaymentHttp} from "./checkout_p5_pay_common.mjs";

const submit="wxpay_refund",lookup="wxpay_refund_query";
const digest=value=>createHash("sha256").update(value).digest("hex");
const denied={status:403,body:{code:"DENIED"}};

export function refundAllowed(policy,action,now){
  const plan=policy.refundOnly,bill=plan?.bill;
  if(!bill||policy.prepay!==false||policy.noticeOnly||policy.routesVerified!==true||
    bill.matched!==true||bill.orderId!==policy.orderId||bill.mchid!==policy.mchid||
    bill.appid!==policy.appid||bill.amount!==1||bill.currency!=="CNY"||bill.status!=="SUCCESS"||
    typeof bill.transaction_id!=="string"||!/^\d{1,32}$/.test(bill.transaction_id)||
    typeof plan.ref!=="string"||!/^[A-Za-z0-9_-]{6,32}$/.test(plan.ref)||
    ![now,plan.from,plan.until,plan.queryUntil].every(Number.isSafeInteger)||
    plan.from<policy.until||plan.from>=plan.until||plan.until-plan.from>900000||
    plan.queryUntil<=plan.until||now<plan.from||now>=plan.queryUntil)return false;
  return action===lookup||(action===submit&&now<plan.until);
}

function paid(policy){
  const {orderId,batch,appid,mchid,owner,until,refundOnly}=policy;
  return {_id:orderId,batch,out_trade_no:orderId,appid,mchid,openid:owner,until,
    status:"paid",attempted:true,due:1,currency:"CNY",transaction_id:refundOnly.bill.transaction_id};
}

function processing(r,policy){
  return r&&!r.review&&Number.isSafeInteger(r.rev)&&r.rev>0&&Number.isSafeInteger(r.confirmedAt)&&
    r.refund?.status==="processing"&&r.refund.amount===1&&
    r.refund.transaction_id===r.transaction_id&&r.refund.out_refund_no===policy.refundOnly.ref;
}

const fieldFor=action=>action===submit?"refundGrant":"refundQueryGrant";

export async function authorizeRefundCall(policy,collection,action,now){
  if(!refundAllowed(policy,action,now))return null;
  const scope=paid(policy),field=fieldFor(action);
  const {data}=await collection.where(scope).get();
  const r=data[0];
  if(data.length!==1||!processing(r,policy)||(action===submit&&r[field]!==undefined))return null;
  const token=randomBytes(32).toString("hex");
  // Only the process which reserved the refund may submit. Incrementing the
  // revision here also excludes concurrent grant writers on the same snapshot.
  const result=await collection.where({...scope,rev:r.rev}).update({data:{
    [field]:digest(token),[field+"Until"]:now+6000,...(action===submit?{rev:r.rev+1}:{})
  }});
  return result.stats.updated===1?token:null;
}

// Installed only in the private merchant function. Reconstruct all payment
// parameters locally; an internal message contains no amount or destination.
export function privateRefund({policy,collection,platformKey,now=Date.now,allowRefund=()=>false,request},sdk){
  const {env,orderId,refundNotifyUrl,refundOnly:plan}=policy;
  const url=new URL(refundNotifyUrl);
  if(!/^[-a-z0-9]{4,64}$/.test(env)||!url.hostname.startsWith(env+"-")||
    !/^[a-z0-9-]+-\d+\.[a-z0-9-]+\.app\.tcloudbase\.com$/.test(url.hostname)||
    refundNotifyUrl!=="https://"+url.hostname+"/p5/wechat/notify"||
    refundNotifyUrl!==policy.paymentNotifyUrl||!refundAllowed(policy,submit,plan.from))
    throw Error("未绑定已核账的原路退款");
  const transaction=plan.bill.transaction_id;
  const enabled=action=>refundAllowed(policy,action,now())&&(action!==submit||allowRefund()===true);
  attachPaymentHttp(sdk,{policy,platformKey,now,request,
    allowRefund:(tx,ref)=>tx===transaction&&ref===plan.ref&&enabled(submit),
    allowRefundQuery:ref=>ref===plan.ref&&enabled(lookup)});
  return async data=>{
    const {_action:action,grant,out_trade_no}=data;
    if(!enabled(action)||out_trade_no!==orderId||typeof grant!=="string"||!/^[a-f0-9]{64}$/.test(grant)||
      (data.envName!==undefined&&data.envName!==env)||
      Object.keys(data).some(k=>!["_action","grant","out_trade_no","envName"].includes(k)))return denied;
    const field=fieldFor(action),scope={...paid(policy),[field]:digest(grant)};
    const {data:rows}=await collection.where(scope).get();
    const r=rows[0],deadline=r?.[field+"Until"];
    if(rows.length!==1||!processing(r,policy)||!Number.isSafeInteger(deadline)||
      deadline<=now()||deadline>now()+6000)return denied;
    const used=await collection.where({...scope,rev:r.rev}).update({data:{[field]:"used"}});
    if(used.stats.updated!==1||deadline<=now()||!enabled(action))return denied;
    const result=action===submit?await sdk.refunds({
      transaction_id:transaction,out_refund_no:plan.ref,notify_url:refundNotifyUrl,
      amount:{total:1,refund:1,currency:"CNY"}
    }):await sdk.find_refunds(plan.ref);
    if(result?.status!==200||!result.proof)throw Error("未确认退款应答");
    return {status:200,body:{code:0,data:result}};
  };
}
