import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {connectCheckout} from "./checkout_p5_connector.mjs";
import {cashier} from "./checkout_p5_cashier.cjs";

const merchant={appid:"trial-app",mchid:"trial-shop",env:"trial-env"};
const policy={...merchant,batch:"trial",orderId:"order001",buyer:"owner",
  owner:createHash("sha256").update("trial-app:trial-env:owner").digest("hex")};
const approval={transaction_id:"txn001",approved:true,amount:1,ref:"refund01"};
const orderPath="/wx-pay/wxpay_order",queryPath="/wx-pay/wxpay_query_order_by_out_trade_no";
const refundPath="/wx-pay/wxpay_refund",refundQuery="/wx-pay/wxpay_refund_query";

function setup(){
  let time=1000;
  const ids={appid:merchant.appid,mchid:merchant.mchid,out_trade_no:policy.orderId};
  const row={...ids,_id:policy.orderId,batch:policy.batch,openid:policy.buyer,
    due:1,currency:"CNY",until:50000,status:"pending",rev:0};
  const collection={where(filter){
    const matches=()=>Object.keys(filter).every(k=>filter[k]===row[k]);
    return {get:async()=>({data:matches()?[structuredClone(row)]:[]}),
      update:async({data})=>{
        if(!matches())return {stats:{updated:0}};
        Object.assign(row,structuredClone(data));
        return {stats:{updated:1}};
      }};
  }};
  const payment={...ids,transaction_id:approval.transaction_id,trade_state:"SUCCESS",
    trade_type:"JSAPI",payer:{openid:policy.buyer},amount:{total:1,payer_total:1,currency:"CNY",payer_currency:"CNY"}};
  const refund={transaction_id:approval.transaction_id,out_trade_no:policy.orderId,out_refund_no:approval.ref,
    refund_id:"rf001",status:"SUCCESS",amount:{total:1,payer_total:1,refund:1,payer_refund:1,currency:"CNY"}};
  const calls=[],lost=new Set();
  const service={...merchant,async invokeVerified(request){
    calls.push(structuredClone(request));
    if(lost.has(request.path))throw Error("no verified response");
    const data={
      [orderPath]:{timeStamp:"1800000000",nonceStr:"abc",package:"prepay_id=trial",signType:"RSA",paySign:"mock",extra:1},
      [queryPath]:payment,[refundPath]:{status:"SUCCESS"},[refundQuery]:refund
    }[request.path];
    return {statusCode:200,data:{code:0,data}};
  }};
  const open=(options={})=>connectCheckout({policy,collection,service,now:()=>time,
    allowOrder:()=>true,allowRefund:()=>true,...options});
  const customer=(api,op,user="owner",extra={})=>api.customer({
    getWXContext:()=>({APPID:merchant.appid,OPENID:user,ENV:merchant.env})},
    {environment:{WX_APPID:merchant.appid,WX_OPENID:user}},{op,...extra});
  return {open,customer,row,service,payment,refund,lost,calls,due:()=>time=row.next};
}

test("收银台只接收白名单参数，先查后记；仅后台批准退款并查回原单",async()=>{
  const {open,customer,row,calls}=setup();
  let launches=0,params;
  const pay=cashier({order:op=>customer(open(),op),wait:async()=>{},
    platform:{requestPayment(p){launches++;params=p;p.success();}}});
  await Promise.all([pay(),pay()]);
  assert.equal(launches,1);
  assert.deepEqual(Object.keys(params).sort(),["fail","nonceStr","package","paySign","signType","success","timeStamp"]);
  assert.deepEqual(calls[0],{method:"POST",path:orderPath,data:{description:"门店自提验收",
    out_trade_no:policy.orderId,amount:{total:1,currency:"CNY"},payer:{openid:policy.buyer}}});
  assert.equal(row.status,"paid");
  assert.equal(row.transaction_id,approval.transaction_id);
  assert.equal(row.paySign,undefined);
  assert.equal((await customer(open(),"start")).state,"paid");
  assert.equal((await open().host.refund({...approval,amount:2})).state,"blocked");
  assert.equal((await open({allowRefund:undefined}).host.refund(approval)).state,"blocked");
  assert.equal((await open().host.refund(approval)).state,"checking");
  assert.equal((await customer(open(),"check")).state,"refunding");
  assert.equal((await open().host.refund()).state,"refunded");
  assert.equal((await customer(open(),"check")).state,"refunded");
  assert.deepEqual(calls.map(c=>c.path),[orderPath,queryPath,refundPath,refundQuery]);
  assert.deepEqual(calls[2].data,{transaction_id:approval.transaction_id,out_refund_no:approval.ref,
    amount:{total:1,refund:1,currency:"CNY"}});
});

test("没有匹配的通道、当前微信、启用开关或锁单时不发送请求",async()=>{
  const {open,customer,service,calls,row}=setup();
  assert.throws(()=>open({service:{...service,mchid:"another"}}));
  assert.throws(()=>open({policy:{...policy,buyer:"another"}}));
  assert.throws(()=>open({service:undefined}));
  assert((await customer(open(),"start","another")).denied);
  assert((await customer(open(),"check","another")).denied);
  assert((await customer(open(),"start","owner",{payer:{openid:"another"}})).denied);
  assert((await customer(open(),"refund")).denied);
  assert((await customer(open({allowOrder:undefined}),"start")).denied);
  assert.equal(row.rev,0);
  row.batch="other";
  await assert.rejects(customer(open(),"start"));
  assert.deepEqual(calls,[]);
});

test("在途停收后不交付迟到的收银台参数，原单仍可查询",async()=>{
  const {open,customer,service,calls,row}=setup();
  let enabled=true;
  const invoke=service.invokeVerified;
  service.invokeVerified=async request=>{
    const result=await invoke(request);
    enabled=false;
    return result;
  };
  const api=open({allowOrder:()=>enabled});
  assert.deepEqual(await customer(api,"start"),{state:"checking"});
  assert.equal(row.attempted,true);
  assert.equal((await customer(api,"start")).state,"paid");
  assert.deepEqual(calls.map(c=>c.path),[orderPath,queryPath]);
});

test("跨实例双击及付款退款回执丢失，停收后仅按原单补查一次",async()=>{
  const {open,customer,lost,calls,row,due}=setup();
  lost.add(orderPath);
  lost.add(refundPath);
  const stopped=()=>open({allowOrder:()=>false,allowRefund:()=>false});
  await Promise.all([customer(open(),"start"),customer(open(),"start")]);
  assert.equal(row.status,"pending");
  due();
  await Promise.all([stopped().host.recover(),stopped().host.recover()]);
  assert.equal(row.status,"paid");
  await Promise.all([open().host.refund(approval),open().host.refund(approval)]);
  assert.equal(row.refund.status,"processing");
  due();
  await Promise.all([stopped().host.recover(),stopped().host.recover()]);
  assert.equal(row.refund.status,"refunded");
  assert.equal(row.next,null);
  assert.deepEqual(calls.map(c=>c.path),[orderPath,queryPath,refundPath,refundQuery]);
});

test("仅核验后的通知可提前查单；查单失败保持待查，重进不重新发起",async()=>{
  const {open,customer,row,calls,payment,lost}=setup();
  lost.add(orderPath);
  lost.add(queryPath);
  const api=open({verifyForward:async(kind,p)=>p==="verified"?payment:null});
  assert.equal((await customer(api,"start")).state,"checking");
  assert.equal(await api.host.callback("payment",payment),false);
  assert.equal(row.next,11000);
  assert(await api.host.callback("payment","verified"));
  assert.equal(row.next,1000);
  assert.equal((await api.host.recover()).state,"checking");
  assert.equal(row.status,"pending");
  lost.clear();
  assert.equal((await customer(open(),"start")).state,"paid");
  assert.deepEqual(calls.map(c=>c.path),[orderPath,queryPath,queryPath]);
});

test("查单错人、错额、错商户均转人工；退款查询串单不记退款",async()=>{
  for(const mismatch of [{payer:{openid:"another"}},{amount:{total:2}},{mchid:"another"}]){
    const {open,customer,payment,row}=setup();
    Object.assign(payment,mismatch);
    await customer(open(),"start");
    assert.equal((await customer(open(),"check")).state,"blocked");
    assert.equal(row.status,"pending");
    assert.equal(row.review,true);
  }
  const {open,customer,refund,row}=setup();
  await customer(open(),"start");
  await customer(open(),"check");
  await open().host.refund(approval);
  refund.out_trade_no="another";
  assert.equal((await open().host.refund()).state,"blocked");
  assert.equal(row.review,true);
  assert.equal(row.refund.status,"processing");
});
