// Trusted host snapshot only. Never ship in the phone bundle.
import {boundRefund} from "./checkout_p5_cart_refund.mjs";
import {isDeepStrictEqual} from "node:util";

function check(ok){
  if(!ok)throw Error("小程序订单来源、凭证或历史记录冲突，停止同步");
}
const positive=n=>Number.isSafeInteger(n)&&n>0;

// Proposed source name, deliberately distinct from all trials. No cloud reads.
export function planDashboard({collection,appid,mchid,documents,existing}){
  check(collection==="checkout_p5_cart_store01"&&/^wx[a-f0-9]{16}$/.test(appid)&&/^\d{10}$/.test(mchid));
  const ledger=new Map(),prior=new Map(),seen=new Set(),changes=[];
  for(const d of documents){
    if(!["transaction","refund","order"].includes(d.kind))continue;
    const key=d.kind+":"+d.key;
    check(d.key&&d.value&&!ledger.has(key));
    ledger.set(key,d.value);
  }
  for(const row of existing){
    check(row.id&&!prior.has(row.id));
    prior.set(row.id,row);
  }
  for(const {kind,key,value:o} of documents){
    if(kind!=="order")continue;
    check(o.appid===appid&&o.mchid===mchid&&key===o.out_trade_no&&/^[a-f0-9]{32}$/.test(key));
    if(["closed","pending"].includes(o.status)&&!o.confirmation&&!o.transaction_id&&!o.review&&!o.refund&&!prior.has(key))continue;
    const c=o.confirmation,t=ledger.get("transaction:"+o.transaction_id);
    check(o.status==="paid"&&!o.review&&o.currency==="CNY"&&positive(o.due)&&o.bill.due===o.due&&
      o.openid&&o.transaction_id&&c?.transaction===o.transaction_id&&c.orderId===key&&c.payer===o.openid&&
      c.currency==="CNY"&&positive(c.confirmedAt)&&c.amount===o.due&&t?.owner===o.openid&&
      t.orderId===key&&t.appid===appid&&t.amount===o.due&&!seen.has(o.transaction_id));
    seen.add(o.transaction_id);
    const r=o.refund;
    if(r)check(boundRefund(o));
    const returned=r?.status==="refunded";
    if(returned){
      const proof=ledger.get("refund:"+r.refund_id);
      check(r.refund_id&&proof?.owner===o.openid&&proof.orderId===key&&proof.ref===r.out_refund_no&&
        proof.amount===o.due&&positive(r.confirmedAt)&&proof.confirmedAt===r.confirmedAt);
    }
    check(o.bill.lines.length&&o.bill.subtotal>=o.due&&positive(o.bill.subtotal));
    const items=o.bill.lines.map(({code,qty})=>{
      check(/^\d{1,18}$/.test(code)&&positive(qty));
      return "KW"+code+"×"+qty;
    }).join("、");
    const row={id:key,confirmedAt:c.confirmedAt,items,discountFen:o.bill.subtotal-o.due,paidFen:o.due,
      refundedFen:returned?o.due:0,refundAt:returned?r.confirmedAt:null,
      status:returned?"已退款":r?"退款中":o.pickup?"已提货":"待自提"};
    const old=prior.get(key);
    if(old){
      for(const k of ["items","paidFen","confirmedAt","discountFen"])check(old[k]===row[k]);
      check(!old.refundedFen||isDeepStrictEqual(old,row));
      check(["待自提","已提货","退款中","已退款"].indexOf(old.status)<=["待自提","已提货","退款中","已退款"].indexOf(row.status));
    }
    if(!isDeepStrictEqual(row,old))changes.push({action:old?"update":"insert",row});
  }
  return changes;
}
