import test from "node:test";
import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,sign} from "node:crypto";
import {audit} from "./checkout_p5_retail_bill.mjs";
import {runDays} from "./checkout_retail_daily.mjs";

const {privateKey,publicKey}=generateKeyPairSync("rsa",{modulusLength:2048});
const appid="wx"+"a".repeat(16),mchid="1111111111",collection="checkout_p5_cart_store01";
const date="2026-12-25",next="2026-12-26",now=Date.parse("2026-12-27T11:00:00+08:00");
const time=s=>Date.parse(s+"+08:00");
function order(){
  const id="a".repeat(32),tx="tx",payer="fake";
  return {appid,mchid,createdAt:time(date+"T08:00:00"),out_trade_no:id,transaction_id:tx,
    status:"paid",currency:"CNY",due:8800,bill:{due:8800},openid:payer,
    confirmation:{confirmedAt:time(date+"T09:31:00"),transaction:tx,orderId:id,payer,amount:8800,currency:"CNY"},
    refund:{orderId:id,transaction_id:tx,out_refund_no:"b".repeat(32),refund_id:"ref",by:"c".repeat(64),
      status:"refunded",amount:8800,afterPickup:false,requestedAt:time(next+"T09:28:00"),confirmedAt:time(next+"T09:32:00")}};
}
function signed(body,status=200){
  const stamp=Math.floor(Date.now()/1000),nonce="test",raw=JSON.stringify(body);
  const signature=sign("RSA-SHA256",Buffer.from(stamp+"\n"+nonce+"\n"+raw+"\n"),privateKey);
  return new Response(raw,{status,headers:{"Wechatpay-Timestamp":String(stamp),"Wechatpay-Nonce":nonce,
    "Wechatpay-Serial":"fake","Wechatpay-Signature":signature.toString("base64")}});
}
function fixture(t,orders,{text,code,bad,proof,changed,invalid}={}){
  t.mock.method(Date,"now",()=>now);
  const calls=[],pages=[];
  const rows=orders.map((value,i)=>({_id:(i+1).toString(16).padStart(32,"0"),value}));
  const cloud={database:()=>({command:{gt:k=>k},collection:name=>{
    const items=name===collection?rows:[];
    return {where:filter=>({
      count:()=>({total:items.length+(changed&&pages.length?1:0)}),
      orderBy:()=>({limit:n=>({get:()=>{
        pages.push(n);
        return {data:items.filter(d=>d._id>(filter._id??"")).slice(0,n)};
      }})})
    })};
  }})};
  const merchant={platform:{publicKey,serial:"fake"},billHeaders:()=>({}),request:async (url,opts)=>{
    calls.push({url,method:opts.method,redirect:opts.redirect});
    if(url.includes("/out-trade-no/")||url.includes("/domestic/refunds/"))return signed(proof);
    if(url.includes("/billdownload/"))return new Response(text);
    if(invalid)return new Response("{}",{status:404});
    if(code)return signed({code},400);
    return signed({download_url:"https://api.mch.weixin.qq.com/v3/billdownload/file?x=1",
      hash_type:"SHA1",hash_value:bad?"00":createHash("sha1").update(text).digest("hex")});
  }};
  return {calls,pages,run:d=>audit({cloud,merchant,policy:{appid,mchid,collection}},d,true)};
}
function tradeBill(o,refund=false,patch={},copies=1){
  const date=refund?"2026-12-26":"2026-12-25";
  const paid=refund?"0.00":"88.00",back=refund?"88.00":"0.00";
  const row={交易时间:date+" 09:30:00",公众账号ID:appid,商户号:mchid,特约商户号:"0",
    微信订单号:o.transaction_id,商户订单号:o.out_trade_no,用户标识:"not-for-output",
    交易类型:"JSAPI",交易状态:refund?"REFUND":"SUCCESS",货币种类:"CNY",应结订单金额:paid,
    代金券金额:"0.00",微信退款单号:refund?o.refund.refund_id:"0",
    商户退款单号:refund?o.refund.out_refund_no:"0",退款金额:back,充值券退款金额:"0.00",
    退款类型:refund?"ORIGINAL":"",退款状态:refund?"SUCCESS":"",手续费:refund?"-0.53":"0.53",
    订单金额:paid,申请退款金额:back,...patch};
  const summary={总交易单数:copies};
  for(const [field,total] of [["应结订单金额","应结订单总金额"],["退款金额","退款总金额"],
    ["充值券退款金额","充值券退款总金额"],["手续费","手续费总金额"],["订单金额","订单总金额"],
    ["申请退款金额","申请退款总金额"]])summary[total]=(Number(row[field])*copies).toFixed(2);
  const data=obj=>Object.values(obj).map(v=>"`"+v).join(",");
  return {date,text:"\uFEFF"+[Object.keys(row).join(","),...Array(copies).fill(data(row)),
    Object.keys(summary).join(","),data(summary),""].join("\r\n")};
}


for(const refund of [false,true])test("daily: split payment and refund "+refund,async t=>{
  const o=order(),before=structuredClone(o),bill=tradeBill(o,refund);
  const f=fixture(t,[o],bill);
  assert.deepEqual(await f.run(bill.date),{ok:true,count:1,date:bill.date,paidFen:refund?0:8800,refundedFen:refund?8800:0});
  assert.deepEqual(o,before);
  assert.equal(f.calls.length,2);
  assert(f.calls.every(c=>c.method==="GET"&&c.redirect==="error"));
});
for(const [config,stage] of [[{code:"STATEMENT_CREATING"},"creating"],[{code:"NO_STATEMENT_EXIST"},"missing"],
  [{invalid:true},"request"],[{bad:true},"checksum"],[{changed:true},"orders"],
  [{text:"bad"},"format"],[tradeBill(order(),false,{订单金额:"85.00"}),"compare"],
  [tradeBill(order(),false,{},2),"compare"]]){
  test("stop on "+stage,async t=>{
    const result=await fixture(t,[order()],{...tradeBill(order()),...config}).run(date);
    assert.equal(result.ok,false);
    assert.equal(result.stage,stage);
    assert(!JSON.stringify(result).includes("fake"));
  });
}
test("pagination beyond 50 and signed zero-transaction day",async t=>{
  const rows=Array.from({length:101},(_,i)=>({appid,mchid,status:"closed",createdAt:time(date+"T08:00:00"),
    out_trade_no:i.toString(16).padStart(32,"0")}));
  const f=fixture(t,rows,{code:"NO_STATEMENT_EXIST"});
  for(const d of ["2026-12-27","2026-11-31",date+"&x","2026-12-22"])assert.equal((await f.run(d)).stage,"not_due");
  assert.equal(f.calls.length,0);
  assert.deepEqual(await f.run(date),{ok:true,date,count:0,paidFen:0,refundedFen:0});
  assert.deepEqual(f.pages,[50,50,50]);
});
test("cross-midnight receipt uses provider time, not local confirmation",async t=>{
  const o=order();
  o.confirmation.confirmedAt=time(next+"T00:01:00");
  const proof={appid,mchid,out_trade_no:o.out_trade_no,transaction_id:o.transaction_id,
    trade_state:"REFUND",amount:{total:o.due,currency:"CNY"},success_time:date+"T09:30:00+08:00"};
  const f=fixture(t,[o],{...tradeBill(o),proof});
  assert.equal((await f.run(date)).paidFen,8800);
  assert(f.calls[0].url.includes("/out-trade-no/"));
});
test("refund counted on acceptance day before confirmation",async t=>{
  const o=order(),r=o.refund;
  r.confirmedAt=now;
  const proof={out_trade_no:o.out_trade_no,transaction_id:o.transaction_id,out_refund_no:r.out_refund_no,
    refund_id:r.refund_id,status:"SUCCESS",create_time:next+"T09:30:00+08:00",amount:{total:8800,refund:8800,currency:"CNY"}};
  assert.equal((await fixture(t,[o],{...tradeBill(o,true),proof}).run(next)).refundedFen,8800);
});
test("do not mark another day's receipt or a failed day complete; successful days skipped",async()=>{
  const receipts=new Map(),calls=[];
  const args={now,start:date,load:d=>receipts.get(d),save:(d,r)=>receipts.set(d,r),
    invoke:async d=>{
      calls.push(d);
      return {ok:true,date:next,count:1,paidFen:8800,refundedFen:0,extra:"private"};
    }};
  assert.deepEqual(await runDays({...args,now:now-3600000}),{off:true});
  assert.deepEqual((await runDays(args)).issues,[{date,stage:"service"}]);
  assert.deepEqual(calls,[next,date]);
  assert.equal(receipts.size,1);
  assert(!("extra" in receipts.get(next)));
  await runDays(args);
  assert.deepEqual(calls,[next,date,date]);
});
test("a broken receipt cannot block the next business day or be overwritten",async()=>{
  let saved;
  const report=await runDays({start:date,now,
    load:d=>d===date?{}:saved,
    invoke:async d=>({ok:true,date:d,count:0,paidFen:0,refundedFen:0}),
    save:(d,r)=>{assert.equal(d,next);saved=r;}});
  assert.equal(saved.date,next);
  assert.deepEqual(report.issues,[{date,stage:"receipt"}]);
});
test("a payment notification without confirmation is not an empty day",async t=>{
  const pending={appid,mchid,status:"pending",notifiedTransaction:"wx",createdAt:time(date+"T08:00:00"),
    out_trade_no:"d".repeat(32)};
  const f=fixture(t,[pending],{code:"NO_STATEMENT_EXIST"});
  assert.deepEqual(await f.run(date),{ok:false,stage:"orders"});
  assert.equal(f.calls.length,0);
});
