// Private offline comparison only. Supply one original WeChat Pay ALL file per
// date and all corresponding cart orders (including the original payment days).
// Local confirmedAt is NOT the platform's accounting date.
import {boundRefund} from "./checkout_p5_cart_refund.mjs";

const sums=[
  ["应结订单金额","应结订单总金额"],["退款金额","退款总金额"],
  ["充值券退款金额","充值券退款总金额"],["手续费","手续费总金额"],
  ["订单金额","订单总金额"],["申请退款金额","申请退款总金额"]
];
const required=["交易时间","公众账号ID","商户号","特约商户号","微信订单号","商户订单号",
  "交易类型","交易状态","货币种类","代金券金额","微信退款单号","商户退款单号",
  "退款类型","退款状态",...sums.map(([name])=>name)];

function check(ok){
  if(!ok)throw new Error("账单格式、范围或汇总不符，请核对原始 ALL 账单");
}
function fen(value){
  check(/^-?\d+\.\d{2}$/.test(value));
  const amount=Number(value.replace(".",""));
  check(Number.isSafeInteger(amount));
  return amount;
}
// WeChat ALL fees can have five decimal places. Compare in 1/100000 yuan.
function amountOf(name,value){
  if(name!=="手续费")return fen(value);
  check(/^-?\d+\.(?:\d{2}|\d{5})$/.test(value));
  const [whole,fraction]=value.split(".");
  return BigInt(whole+fraction.padEnd(5,"0"));
}
function fields(line){
  const names=line.split(",");
  check(new Set(names).size===names.length);
  return names;
}
function record(names,line){
  const values=line.split(",");
  check(values.length===names.length&&values.every(v=>v.startsWith("`")));
  return Object.fromEntries(names.map((name,i)=>[name,values[i].slice(1)]));
}

function parseDay({date,text},mchid){
  check(/^\d{4}-\d{2}-\d{2}$/.test(date)&&Number.isFinite(Date.parse(date))&&
    new Date(date).toISOString().slice(0,10)===date&&typeof text==="string");
  const lines=text.replace(/^\uFEFF/,"").replace(/\r?\n$/,"").split(/\r?\n/);
  check(lines.length>=4);
  const names=fields(lines[0]);
  check(required.every(k=>names.includes(k))&&!names.includes("退款申请时间"));
  const totals=record(fields(lines.at(-2)),lines.at(-1));
  const rows=lines.slice(1,-2).map(line=>record(names,line));
  check(totals.总交易单数===String(rows.length));
  for(const row of rows){
    const time=row.交易时间;
    const iso=time.replace(" ","T")+".000Z";
    check(time.startsWith(date+" ")&&Number.isFinite(Date.parse(iso))&&
      new Date(iso).toISOString()===iso&&row.商户号===mchid);
    for(const name of ["代金券金额",...sums.map(([k])=>k)]){
      row[name]=amountOf(name,row[name]);
      check(name==="手续费"||row[name]>=0);
    }
  }
  for(const [name,total] of sums){
    const amount=rows.reduce((sum,r)=>sum+BigInt(r[name]),0n);
    check(amount===BigInt(amountOf(name,totals[total])));
  }
  return rows;
}

function compare(o,row){
  if(o.status!=="paid"||o.review||o.needsAttention)return "订单状态待核对";
  const proof=o.confirmation;
  if(!o.transaction_id||row.微信订单号!==o.transaction_id||proof?.transaction!==o.transaction_id||
    proof.orderId!==o.out_trade_no||!o.openid||proof.payer!==o.openid||
    !Number.isSafeInteger(proof.confirmedAt)||proof.confirmedAt<=0)return "支付凭证不符";
  if(row.交易类型!=="JSAPI"||row.特约商户号!=="0"||row.货币种类!=="CNY"||
    row.代金券金额!==0||row.充值券退款金额!==0)return "非首版普通商户交易";
  if(o.currency!=="CNY"||proof.currency!=="CNY"||o.due!==o.bill?.due||
    !Number.isSafeInteger(o.due)||o.due<=0||proof.amount!==o.due)return "订单金额不符";
  if(row.交易状态==="SUCCESS"){
    if(row.订单金额!==o.due||row.应结订单金额!==o.due||row.退款金额||row.申请退款金额||
      row.退款状态||row.退款类型||row.微信退款单号!=="0"||row.商户退款单号!=="0")return "支付明细不符";
    return;
  }
  const r=o.refund;
  if(!boundRefund(o)||!r.refund_id||r.refund_id!==row.微信退款单号||
    r.out_refund_no!==row.商户退款单号||row.退款类型!=="ORIGINAL")return "退款凭证不符";
  if(row.订单金额||row.应结订单金额||row.退款金额!==o.due||row.申请退款金额!==o.due)
    return "退款金额不符";
  if(row.退款状态!=="SUCCESS"||r.status!=="refunded"||
    !Number.isSafeInteger(r.confirmedAt)||r.confirmedAt<r.requestedAt)return "需查原退款单";
}

// No raw identities or bill text in the result. Even a valid file is not
// proof of payment: this never authorizes fulfillment or a wallet mutation.
export function reconcileCartBills(input){
  return reconcile(input);
}

// Expected events are resolved by the private host, never by the requesting client.
export function reconcileDay({appid,mchid,events,date,text}){
  const expected=new Map();
  for(const {order,pay,refund} of events){
    check(order.status==="paid"&&(pay||refund)&&!expected.has(order.out_trade_no));
    expected.set(order.out_trade_no,{pay,refund});
  }
  return reconcile({appid,mchid,orders:events.map(e=>e.order),bills:[{date,text}]},expected);
}

function reconcile({appid,mchid,orders,bills},expected){
  check(typeof appid==="string"&&appid&&typeof mchid==="string"&&mchid&&
    Array.isArray(bills)&&bills.length&&Array.isArray(orders));
  const index=new Map(),days=new Set(),seen=new Map(),issues=[];
  const flag=(id,reason,date)=>issues.push({tail:/^[a-f0-9]{32}$/.test(id)?id.slice(-8):"未知",reason,date});
  const totals={paidFen:0,refundedFen:0};
  for(const o of orders){
    const id=o.out_trade_no;
    check(o.appid===appid&&o.mchid===mchid&&typeof id==="string"&&/^[a-f0-9]{32}$/.test(id)&&!index.has(id));
    index.set(id,o);
    if(o.review||o.needsAttention||!["pending","paid","closed"].includes(o.status)||
      (o.status!=="paid"&&(o.transaction_id||o.confirmation||o.refund)))flag(id,"订单状态待核对");
  }
  for(const bill of bills){
    const {date}=bill;
    check(!days.has(date));
    days.add(date);
    for(const row of parseDay(bill,mchid)){
      const id=row.商户订单号,o=index.get(id);
      if(row.公众账号ID!==appid){
        if(o)flag(id,"小程序不符",date);
        continue;
      }
      if(!o){flag(id,"账单有记录，订单未找到",date);continue;}
      const kind=row.交易状态;
      if(!["SUCCESS","REFUND"].includes(kind)){flag(id,"未支持的交易状态",date);continue;}
      if(expected&&!expected.get(id)[kind==="SUCCESS"?"pay":"refund"])flag(id,"交易日期不符",date);
      const keys=[kind+":"+id,kind+":wx:"+row.微信订单号];
      if(kind==="REFUND")keys.push("refund:"+row.微信退款单号,"ref:"+row.商户退款单号);
      if(keys.some(key=>seen.has(key)))flag(id,"重复流水",date);
      keys.forEach(key=>seen.set(key,row.交易时间));
      const reason=compare(o,row);
      if(reason)flag(id,reason,date);
      else if(kind==="SUCCESS")totals.paidFen+=o.due;
      else totals.refundedFen+=o.due;
    }
  }
  for(const [id,o] of index){
    const paid=seen.get("SUCCESS:"+id),refund=seen.get("REFUND:"+id);
    if((expected?expected.get(id).pay:o.status==="paid")&&!paid)flag(id,"缺支付明细");
    if((expected?expected.get(id).refund:o.refund)&&!refund)flag(id,"缺退款明细，需查原退款单");
    if(paid&&refund&&refund<paid)flag(id,"退款早于支付");
  }
  if(!expected&&!seen.size&&!issues.length)flag("","无可核对的本小程序交易");
  check(Object.values(totals).every(Number.isSafeInteger));
  return issues.length?{ok:false,issues}:{ok:true,...totals};
}
