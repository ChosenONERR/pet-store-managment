import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {bindCheckout} from "./checkout_p5_binding.mjs";

function setup(){
  const policy={appid:"app",env:"env",owner:createHash("sha256").update("app:env:me").digest("hex"),
    mchid:"shop",orderId:"order001"};
  const ids={appid:"app",mchid:"shop",out_trade_no:"order001"};
  const row={...ids,openid:"me",due:1,currency:"CNY",rev:0,until:50000,status:"pending"};
  const store={read:async()=>structuredClone(row),replace:async(rev,v)=>{
    if(row.rev!==rev)return false;
    Object.assign(row,v);return true;
  }};
  const sent=[];
  const session={...policy,openid:"me",start:async req=>{
    sent.push(req);
    return {statusCode:200,data:{code:0,data:{timeStamp:"1800000000",nonceStr:"abc",
      package:"prepay_id=test",signType:"RSA",paySign:"mock",extra:"ignore"}}};
  }};
  const channel={};
  const api=bindCheckout({policy,store,channel,now:()=>1000});
  const start=(user="me",event={op:"start"})=>api.customer({
    getWXContext:()=>({OPENID:user,APPID:"app",ENV:"env"})},
    {environment:{WX_OPENID:user,WX_APPID:"app"}},event);
  const notice={...ids,payer:{openid:"me"},trade_type:"JSAPI",transaction_id:"txn",trade_state:"SUCCESS",
    amount:{total:1,currency:"CNY",payer_total:1,payer_currency:"CNY"}};
  return {start,row,sent,session,channel,notice,callback:api.callback};
}
test("无可信通道、伪造参数、他人微信及错付身份均不下单",async()=>{
  const {start,channel,sent,session}=setup();
  assert((await start()).denied);
  channel.openBoundSession=async()=>session;
  assert((await start("other")).denied);
  assert((await start("me",{op:"start",openid:"me"})).denied);
  session.openid="other";
  assert((await start()).denied);
  assert.equal(sent.length,0);
});
test("并发仅一次发起固定一分钱，客户端只收到收银台参数",async()=>{
  const {start,channel,sent,session}=setup();
  channel.openBoundSession=async()=>session;
  const results=await Promise.all([start(),start()]);
  assert.equal(sent.length,1);
  assert.equal(sent[0].data.amount.total,1);
  assert.equal(results.find(r=>r.launch).launch.extra,undefined);
});
test("明文无效，可信付款通知只提前查单，不入账",async()=>{
  const {row,notice,callback,channel}=setup();
  Object.assign(row,{attempted:true,next:9000});
  assert.equal(await callback("payment",notice),false);
  channel.verifyForward=async()=>notice;
  assert(await callback("payment",{}));
  assert(await callback("payment",{}));
  assert.equal(row.rev,1);
  assert.equal(row.next,1000);
  assert.equal(row.status,"pending");
});
test("退款通知须匹配已批准的原单，不能直接标记退款",async()=>{
  const {row,notice,callback,channel}=setup();
  Object.assign(row,{status:"paid",transaction_id:"txn",next:9000,refund:{
    transaction_id:"txn",out_refund_no:"ref",amount:1,status:"processing"}});
  Object.assign(notice,{refund_id:"refund",refund_status:"SUCCESS",out_refund_no:"other"});
  Object.assign(notice.amount,{refund:1,payer_refund:1});
  channel.verifyForward=async()=>notice;
  assert.equal(await callback("refund",{}),false);
  notice.out_refund_no="ref";
  assert(await callback("refund",{}));
  assert.equal(row.next,1000);
  assert.equal(row.refund.status,"processing");
});
