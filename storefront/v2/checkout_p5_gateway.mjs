// Offline pay-common boundary. Only the host may inject a bound payer and
// trusted response transport. No public route, raw client identity or credentials.
import {reconcilePayment,reconcileRefund} from "./checkout_p5_reconcile.mjs";

const pending={state:"checking"};
const blocked={state:"blocked"};
const validId=s=>typeof s==="string"&&/^[A-Za-z0-9_-]{6,32}$/.test(s);

export async function timedRequest(transport,request){
  let timer;
  try{
    return await Promise.race([transport(request),new Promise(resolve=>{timer=setTimeout(resolve,5000);})]);
  }catch{return null;}
  finally{clearTimeout(timer);}
}

export function paymentGateway({store,transport,enabled=()=>false,now=Date.now,merchant,originalRefund=false}){
  const {appid,mchid}=merchant??{appid:"fake-app",mchid:"fake-shop"};
  // One immutable host-selected trial order. replace must atomically check rev.
  async function read(){
    const r=structuredClone(await store.read());
    if(!appid||!mchid||r.appid!==appid||r.mchid!==mchid||r.due!==1||r.currency!=="CNY"||
      !validId(r.out_trade_no)||!r.openid||!Number.isSafeInteger(r.rev)||r.rev<0||!Number.isSafeInteger(r.until))
      throw Error("仅支持本地模拟锁单");
    return r;
  }
  const save=async(r,patch)=>(await store.replace(r.rev,{...r,...patch,rev:r.rev+1}))===true;
  async function call(action,data){
    const packet=await timedRequest(transport,{method:"POST",path:"/wx-pay/wxpay_"+action,data});
    return packet?.statusCode===200&&packet.data?.code===0?packet.data.data:null;
  }
  async function check(r){
    if(r.review)return blocked;
    if(r.refund)return {state:r.refund.status==="refunded"?"refunded":"refunding"};
    if(r.status==="paid")return {state:"paid",amount:r.due};
    if(r.status!=="pending"||!r.attempted)return blocked;
    const q=await call("query_order_by_out_trade_no",{out_trade_no:r.out_trade_no});
    const decision=reconcilePayment(r,q,now());
    if(decision.action==="pay_and_redeem"&&q.amount?.total===r.due&&q.amount.currency===r.currency){
      if(await save(r,{status:"paid",transaction_id:q.transaction_id,confirmedAt:now(),next:null}))
        return {state:"paid",amount:r.due};
    }else if(decision.action==="manual_review"){
      await save(r,{review:true,next:null});
      return blocked;
    }
    return pending;
  }
  // subject comes from the server's verified invocation context, never event data.
  async function customer(subject,op){
    const r=await read();
    if(typeof subject!=="string"||!subject.trim()||subject!==r.openid||r.review)return blocked;
    if(op==="check")return check(r);
    // Explicit merchant scopes must launch through bindCheckout, never this mock path.
    if(merchant||op!=="start")return blocked;
    if(r.attempted||r.status==="paid")return check(r);
    if(enabled()!==true||r.status!=="pending"||r.until<=now()||
      !await save(r,{attempted:true,next:now()+10000,checks:0}))return blocked;
    if(enabled()!==true||r.until<=now())return blocked;
    const params=await call("order",{out_trade_no:r.out_trade_no,description:"模拟门店自提",
      amount:{total:r.due,currency:r.currency}});
    if(!params||(await read()).rev!==r.rev+1||enabled()!==true||now()>=r.until)return pending;
    const {timeStamp,nonceStr,package:pkg,signType,paySign}=params;
    if(typeof timeStamp!=="string"||!/^\d{10}$/.test(timeStamp)||typeof nonceStr!=="string"||
      !nonceStr.trim()||nonceStr.length>32||typeof pkg!=="string"||!/^prepay_id=[\w-]{1,64}$/.test(pkg)||
      signType!=="RSA"||typeof paySign!=="string"||!paySign.trim())return pending;
    return {state:"launch",launch:{timeStamp,nonceStr,package:pkg,signType,paySign}};
  }
  // Host-only approval and status lookup; no refund operation on customer().
  async function refund(approval){
    const r=await read();
    if(r.status!=="paid"||r.review||!r.transaction_id)return blocked;
    if(originalRefund&&(r.attempted!==true||!Number.isSafeInteger(r.confirmedAt)))return blocked;
    if(!r.refund){
      if(enabled()!==true||approval?.approved!==true||approval.transaction_id!==r.transaction_id||
        approval.amount!==r.due||!validId(approval.ref))return blocked;
      const record={transaction_id:r.transaction_id,out_refund_no:approval.ref,amount:r.due,status:"processing"};
      if(!await save(r,{refund:record,next:now()+60000,checks:0})||enabled()!==true)return pending;
      const receipt=await call("refund",{transaction_id:r.transaction_id,out_refund_no:approval.ref,
        amount:{refund:r.due,total:r.due,currency:r.currency}});
      // A signed application receipt binds the provider ID, never finalizes.
      // Read again: an early notification may already have moved next forward.
      if(originalRefund&&receipt){
        const current=await read();
        if(current.review||current.refund?.status!=="processing"||
          current.refund.out_refund_no!==record.out_refund_no)return pending;
        if(refundDecision(current,receipt).action==="manual_review"){
          await save(current,{review:true,next:null});
          return blocked;
        }
        await save(current,{refund:{...current.refund,refund_id:receipt.refund_id}});
      }
      return pending;
    }
    if(r.refund.status==="refunded")return {state:"refunded"};
    return checkRefund(r);
  }
  function refundDecision(r,result){
    if(originalRefund&&result&&(result.channel!=="ORIGINAL"||
      (result.mchid!=null&&result.mchid!==mchid)||(result.appid!=null&&result.appid!==appid)))
      return {action:"manual_review"};
    return reconcileRefund(r,r.refund,result);
  }
  async function checkRefund(r){
    const result=await call("refund_query",{out_refund_no:r.refund.out_refund_no});
    const decision=refundDecision(r,result);
    if(decision.action==="manual_review"){
      await save(r,{review:true,next:null});
      return blocked;
    }
    if(decision.action==="record_refund"&&await save(r,{next:null,refund:{...r.refund,status:"refunded",refund_id:decision.refund_id}}))
      return {state:"refunded"};
    return pending;
  }
  // Host tick only. Commit the next deadline before I/O so a crash cannot lose the job.
  async function recover(){
    const r=await read();
    if(r.review||!Number.isSafeInteger(r.next)||r.next>now())return {state:"idle"};
    const refunding=r.status==="paid"&&r.refund?.status==="processing";
    if(!refunding&&!(r.status==="pending"&&r.attempted&&!r.refund))return blocked;
    if(!Number.isSafeInteger(r.checks)||r.checks<0||r.checks>=12){
      await save(r,{review:true,next:null});
      return blocked;
    }
    const delay=refunding?[60000,60000,60000,60000,300000]:[15000,30000,60000];
    const patch={checks:r.checks+1,next:now()+delay[Math.min(r.checks,delay.length-1)]};
    if(!await save(r,patch))return {state:"idle"};
    const claimed={...r,...patch,rev:r.rev+1};
    return refunding?checkRefund(claimed):check(claimed);
  }
  return {customer,refund,recover};
}
