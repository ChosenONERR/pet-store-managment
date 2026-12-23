// One owner, one order, no refund operation. The two private functions share
// the existing admin-only order, not a static secret or a public gateway.
import {createHash,randomBytes} from "node:crypto";
import {attachPaymentHttp} from "./checkout_p5_pay_common.mjs";

const start="wxpay_order",check="wxpay_query_order_by_out_trade_no";
const digest=value=>createHash("sha256").update(value).digest("hex");
const deny={status:403,body:{code:"DENIED"}};

function pending(policy){
  const {orderId,batch,appid,mchid,owner,until}=policy;
  return {_id:orderId,out_trade_no:orderId,batch,appid,mchid,openid:owner,until,
    status:"pending",released:true,attempted:true,due:1,currency:"CNY"};
}

export function prepayAllowed(policy,action,now){
  if(policy.prepay!==true||policy.noticeOnly||policy.routesVerified!==true||
    !Number.isSafeInteger(policy.until)||!Number.isSafeInteger(policy.queryUntil)||
    policy.queryUntil<=policy.until||policy.queryUntil-policy.until>7200000||
    now<policy.until-900000||now>=policy.queryUntil)return false;
  return action===check||(action===start&&policy.until-now>65000);
}

// Save only the digest. The merchant side consumes it before I/O; retries
// after an uncertain response may query, never repeat a prepayment.
export async function authorizeCall(policy,collection,action,now){
  if(!prepayAllowed(policy,action,now))return null;
  const id=randomBytes(32).toString("hex");
  const field=action===start?"launchGrant":"queryGrant";
  const scope=pending(policy);
  const {data}=await collection.where(scope).get();
  const r=data[0];
  if(data.length!==1||!Number.isSafeInteger(r.rev)||r.review||r.refund||
    (action===start&&(r.launchGrant!==null||r.rev!==1)))return null;
  const guard={...scope,rev:r.rev};
  // The pre-seeded lock explicitly starts with launchGrant:null. A second
  // writer cannot overwrite a grant even while the ledger revision is unchanged.
  if(action===start)guard.launchGrant=null;
  const result=await collection.where(guard).update({data:{
    [field]:digest(id),[field+"Until"]:now+6000
  }});
  return result.stats.updated===1?id:null;
}

export function privatePrepay({policy,collection,platformKey,now=Date.now,allowOrder=()=>false,request},sdk){
  const {env,appid,owner,orderId,until,paymentNotifyUrl}=policy;
  const url=new URL(paymentNotifyUrl);
  if(!/^[-a-z0-9]{4,64}$/.test(env)||!url.hostname.startsWith(env+"-")||
    !/^[a-z0-9-]+-\d+\.[a-z0-9-]+\.app\.tcloudbase\.com$/.test(url.hostname)||
    paymentNotifyUrl!=="https://"+url.hostname+"/p5/wechat/notify")
    throw Error("未绑定专用通知路径");
  const payer=id=>typeof id==="string"&&!!id&&digest([appid,env,id].join(":"))===owner;
  attachPaymentHttp(sdk,{policy,platformKey,now,request,allowOrder:id=>payer(id)&&allowOrder()===true});
  return async data=>{
    const {_action:action,grant,out_trade_no}=data;
    if(!prepayAllowed(policy,action,now())||out_trade_no!==orderId||
      typeof grant!=="string"||!/^[a-f0-9]{64}$/.test(grant)||
      (data.envName!==undefined&&data.envName!==env))return deny;
    const keys=["_action","grant","out_trade_no","envName"];
    if(action===start){
      keys.push("payer");
      if(!payer(data.payer?.openid)||allowOrder()!==true)return deny;
    }
    if(Object.keys(data).some(k=>!keys.includes(k)))return deny;
    const field=action===start?"launchGrant":"queryGrant";
    const scope={...pending(policy),[field]:digest(grant)};
    const rows=(await collection.where(scope).get()).data;
    const r=rows[0],deadline=r?.[field+"Until"];
    if(rows.length!==1||r.review||r.refund||!Number.isSafeInteger(r.rev)||
      !Number.isSafeInteger(deadline)||deadline<=now()||deadline>now()+6000)return deny;
    const used=await collection.where({...scope,rev:r.rev}).update({data:{[field]:"used"}});
    if(used.stats.updated!==1||deadline<=now()||!prepayAllowed(policy,action,now()))return deny;
    if(action===start&&allowOrder()!==true)return deny;
    const result=action===start?await sdk.transactions_jsapi({
      description:"门店自提验收",out_trade_no:orderId,amount:{total:1,currency:"CNY"},
      payer:{openid:data.payer.openid},notify_url:paymentNotifyUrl,
      time_expire:new Date(until).toISOString().replace(/\.\d{3}Z$/,"+00:00")
    }):await sdk.query({out_trade_no:orderId});
    if(result?.status!==200||!result.proof)throw Error("未确认微信应答");
    return {status:200,body:{code:0,data:result}};
  };
}
