// Private, full-order refunds. Submission is never proof of a successful return.
import {reconcileRefund} from "./checkout_p5_reconcile.mjs";

export function boundRefund(o){
  const r=o.refund;
  return o.status==="paid"&&r&&["processing","refunded"].includes(r.status)&&
    /^[a-f0-9]{32}$/.test(r.out_refund_no)&&r.transaction_id===o.transaction_id&&
    r.amount===o.due&&r.orderId===o.out_trade_no&&/^[a-f0-9]{64}$/.test(r.by)&&
    r.afterPickup===!!o.pickup&&Number.isSafeInteger(r.requestedAt)&&
    r.requestedAt>=(o.pickup?.at??o.confirmation?.confirmedAt);
}

// Run inside the original order transaction. Keep the historical return receipt
// independent of the current wallet: a returned ticket can be used again.
export async function settleRefund({o,store,ledger,owner,grants,time,submission,query}){
  const r={...o.refund},id=o.out_trade_no;
  const save=patch=>store.write("order",id,{...o,refund:r,...patch});
  const review=()=>save({review:true,next:null});
  if(!boundRefund(o)||r.status!=="processing"||time<r.requestedAt)return review();
  for(const response of [submission,query]){
    if(!response)continue;
    const result=reconcileRefund(o,r,response);
    if(result.action==="manual_review"||response.channel!=="ORIGINAL"||
      (response.mchid!=null&&response.mchid!==o.mchid))return review();
    r.refund_id=response.refund_id;
  }
  if(query?.status!=="SUCCESS"){
    if(r.checks>=24)return review();
    return save({next:time+60000});
  }

  if(await ledger.read("refund",r.refund_id))return review();
  const wallet=await grants(),returned=[],expired=[];
  for(const discount of o.bill.discounts){
    const ticket=wallet.find(g=>g.id===discount.id);
    if(!ticket||ticket.status!=="redeemed"||ticket.orderId!==id||time<ticket.terms.useStart)return review();
    if(time>=ticket.terms.useEnd){
      expired.push(ticket.id);
    }else{
      ticket.status="available";
      delete ticket.orderId;
      returned.push(ticket.id);
    }
  }
  await ledger.write("refund",r.refund_id,{orderId:id,owner,amount:o.due,ref:r.out_refund_no,
    confirmedAt:time,returned,expired});
  if(returned.length)await store.write("wallet",owner,wallet);
  r.status="refunded";
  r.confirmedAt=time;
  await save({next:null});
}
