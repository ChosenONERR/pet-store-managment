import test from "node:test";
import assert from "node:assert/strict";
import {reconcilePayment, reconcileRefund} from "./checkout_p5_reconcile.mjs";

const ids={appid:"test-app",mchid:"test-store",out_trade_no:"order-one"};
const order={...ids,openid:"buyer",due:8800,currency:"CNY",until:100,status:"pending"};
const amount={total:8800,payer_total:8800,currency:"CNY",payer_currency:"CNY"};
const success={...ids,payer:{openid:"buyer"},amount,transaction_id:"txn-one",trade_state:"SUCCESS",trade_type:"JSAPI"};
const paid={...order,status:"paid",transaction_id:success.transaction_id};
const closed={...order,status:"closed"};
const check=(q,o=order,time=90)=>reconcilePayment(o,q,time).action;

test("退出收银台和超时本身不释放券，查到未付才建议关单，再查到已关才释放",()=>{
  const unpaid={...ids,trade_state:"NOTPAY"};
  const stop={...ids,trade_state:"CLOSED"};
  assert.equal(check(null,order,101),"query_again");
  assert.equal(check({errMsg:"requestPayment:ok"}),"manual_review");
  assert.equal(check(unpaid),"wait");
  assert.equal(check(unpaid,order,100),"request_close");
  assert.equal(check(unpaid,{...order,cancelRequested:true}),"request_close");
  assert.equal(check(stop),"close_and_release");
  assert.equal(check(stop,closed),"unchanged");
  assert.equal(check(stop,paid),"manual_review");
  assert.equal(check({...stop,transaction_id:"txn"}),"manual_review");
});

test("券后 88 元到账：重复通知不再核销，迟到成功与已关单冲突需人工复核",()=>{
  assert.deepEqual(reconcilePayment(order,success,101),{action:"pay_and_redeem",transaction_id:"txn-one"});
  assert.equal(check(success,paid),"unchanged");
  assert.equal(check(success,closed),"manual_review");
  assert.equal(check({...success,transaction_id:"different"},paid),"manual_review");
  assert.equal(check({...ids,trade_state:"NOTPAY"},paid),"unchanged");
});

test("拒绝商户、应用、订单、顾客、渠道、币种及金额不一致或缺失",()=>{
  for(const patch of [{appid:"other"},{mchid:"another"},{out_trade_no:"two"},{payer:{openid:"someone"}},
    {trade_type:"NATIVE"},{transaction_id:""},{trade_state:"UNKNOWN"},{amount:null},{payer:null},
    ...[{total:9800},{total:8800.1},{payer_total:8600},{total:"8800"},{currency:"USD"},{payer_currency:null}]
      .map(delta=>({amount:{...amount,...delta}}))])
    assert.equal(check({...success,...patch}),"manual_review");
  assert.equal(check(success,{...order,due:0}),"manual_review");
});

const refund={transaction_id:paid.transaction_id,out_refund_no:"return-one",amount:8800,status:"processing"};
const refunded={...refund,refund_id:"refund-one",status:"refunded"};
const response={...refund,refund_id:"refund-one",out_trade_no:ids.out_trade_no,status:"SUCCESS",
  amount:{total:8800,refund:8800,payer_total:8800,payer_refund:8800,currency:"CNY"}};
const verify=(delta,request=refund)=>reconcileRefund(paid,request,{...response,...delta}).action;

test("转入退款和退款受理不是成功；整单退款核对成功后重放不重复处理",()=>{
  assert.equal(check({...success,trade_state:"REFUND"},paid),"query_refund");
  assert.equal(verify({status:"PROCESSING"}),"query_again");
  assert.equal(reconcileRefund(paid,refund,null).action,"query_again");
  assert.equal(verify({}),"record_refund");
  assert.equal(verify({},refunded),"unchanged");
});

test("退款异常、身份冲突、部分退款和实退不足都不自动记成功",()=>{
  for(const patch of [{status:"CLOSED"},{status:"ABNORMAL"},{out_refund_no:"other"},{transaction_id:"other"},
    {out_trade_no:"other"},{refund_id:""},{amount:{...response.amount,payer_refund:8000}},
    {amount:{...response.amount,refund:8000}}])assert.equal(verify(patch),"manual_review");
  assert.equal(verify({refund_id:"other"},refunded),"manual_review");
  assert.equal(verify({},{...refund,amount:8000}),"manual_review");
  assert.equal(reconcileRefund(order,refund,response).action,"manual_review");
});
