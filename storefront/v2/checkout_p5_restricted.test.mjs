import assert from "node:assert/strict";
import {test} from "node:test";
import {generateKeyPairSync} from "node:crypto";
import {restrictedPayment} from "./checkout_p5_restricted.mjs";
import {wechatRecoveryHandler} from "./checkout_p5_cloudbase_pay.mjs";

let http;
const handle=restrictedPayment({
  apiV3Key:"0".repeat(32),wxPayPublicKeyId:"PUB_KEY_ID_TEST",
  wxPayPublicKey:generateKeyPairSync("rsa",{modulusLength:2048}).publicKey.export({format:"pem",type:"spki"})
},class {createHttp(client){http=client;}});
const send=(data,path="/")=>handle(path,Buffer.from(JSON.stringify(data)),{});
test("未绑定订单时拒绝全部交易、查询、转账及原模板路由",async()=>{
  for(const action of ["wxpay_order","wxpay_query_order_by_out_trade_no","wxpay_refund","wxpay_refund_query",
    "wxpay_transfer","wxpay_close_order","wxpay_order_h5"]){
    assert.equal((await send({_action:action})).status,403);
    assert.equal((await send({},"/wx-pay/"+action)).status,403);
  }
  assert.throws(()=>http.get("https://example.invalid"));
  assert.throws(()=>http.post("https://example.invalid"));
  assert.equal((await send({_action:"p5_locked_status",order:true})).status,403);
});
test("转发明文、缺失签名与未匹配订单不确认",async()=>{
  for(const data of [{ParsedContent:{}},{rawData:{}},{ParsedNotify:{}},{event_type:"TRANSACTION.SUCCESS"},
    {event_type:"REFUND.SUCCESS"},{_action:"refundTrigger"}])assert.equal((await send(data)).status,500);
});
test("补查仅固定定时器检查原集成关闭状态，忽略传入的交易参数",async()=>{
  let count=0;
  const options={policy:null,env:"example",payFunction:"pinned",triggerName:"tick",until:Date.now()+20000,
    init:()=>({callFunction:async({name,data})=>{
      count++;assert.equal(name,"pinned");assert.deepEqual(data,{_action:"p5_locked_status"});
      return {requestId:"id",result:(await send(data)).body};
    }})};
  const tick=wechatRecoveryHandler(options);
  const event={Type:"Timer",TriggerName:"tick",policy:{},_action:"wxpay_order"};
  assert.deepEqual(await tick({}),{denied:true});
  assert.deepEqual(await wechatRecoveryHandler({...options,until:0})(event),{denied:true});
  assert.deepEqual(await tick(event),{state:"idle",locked:true});
  assert.equal(count,1);
});
