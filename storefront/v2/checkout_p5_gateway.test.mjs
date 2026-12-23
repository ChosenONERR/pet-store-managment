import test from "node:test";
import assert from "node:assert/strict";
import {paymentGateway} from "./checkout_p5_gateway.mjs";
import {cashier} from "./checkout_p5_cashier.cjs";

const approval={transaction_id:"tx123456",ref:"refund01",approved:true,amount:1};
function fixture(mode={}){
  const base={appid:"fake-app",mchid:"fake-shop",out_trade_no:"order001"};
  let row={...base,openid:"buyer",due:1,currency:"CNY",until:Date.now()+60000,status:"pending",rev:0,...mode.row};
  const store={read:()=>row,replace:(rev,next)=>{
    if(mode.conflict||rev!==row.rev)return false;
    row=next;
    return true;
  }};
  const paths=[];
  async function transport({method,path,data}){
    paths.push(path);
    if(method!=="POST")return null;
    const id={transaction_id:approval.transaction_id,out_trade_no:base.out_trade_no};
    const amount={total:1,payer_total:1,currency:"CNY",payer_currency:"CNY"};
    let result;
    switch(path){
      case "/wx-pay/wxpay_order":
        if(!row.attempted||data.amount.total!==1||data.payer||mode.lost)throw Error();
        result={timeStamp:"1797800000",nonceStr:"abc",package:"prepay_id=mock",signType:"RSA",
          paySign:"mock",extra:"hidden"};
        break;
      case "/wx-pay/wxpay_query_order_by_out_trade_no":
        result=mode.cancel?{...base,trade_state:"NOTPAY"}:{...base,...id,trade_state:"SUCCESS",
          trade_type:"JSAPI",payer:{openid:"buyer"},amount:{...amount,total:mode.total??1}};
        break;
      case "/wx-pay/wxpay_refund":
        if(mode.lostRefund)throw Error();
        result={status:"SUCCESS"};
        break;
      case "/wx-pay/wxpay_refund_query":
        result={...id,refund_id:"refund_id",out_refund_no:data.out_refund_no,status:"SUCCESS",
          amount:{...amount,refund:1,payer_refund:1}};
        break;
    }
    return {statusCode:200,data:{code:0,data:result}};
  }
  const open=()=>paymentGateway({store,transport,enabled:()=>!mode.stop});
  const calls=[];
  const pay=cashier({order:op=>open().customer("buyer",op),wait:async()=>{},
    platform:{requestPayment(params){calls.push(params);mode.cancel?params.fail():params.success();}}});
  return {open,pay,paths,calls,store};
}
test("重复点击仅调起一次，重新进入按原单核实，不存收银台参数",async()=>{
  const {pay,calls,paths,store,open}=fixture();
  await Promise.all([pay(),pay()]);
  assert.equal(calls.length,1);
  assert.equal(calls[0].extra,undefined);
  assert.equal((await open().customer("buyer","start")).state,"paid");
  assert.deepEqual(paths,["/wx-pay/wxpay_order","/wx-pay/wxpay_query_order_by_out_trade_no"]);
  assert(!JSON.stringify(store.read()).includes("prepay_id"));
});
test("错额不入账；取消且未支付不重发；下单回执丢失可查回",async()=>{
  assert.equal((await fixture({total:2}).pay()).state,"blocked");
  const cancelled=fixture({cancel:true});
  assert.equal((await cancelled.pay()).state,"checking");
  assert.equal(cancelled.calls.length,1);
  const lost=fixture({lost:true});
  assert.equal((await lost.pay()).state,"paid");
  assert.equal(lost.calls.length,0);
});
test("限额、身份、停收与存储冲突均不发起支付",async()=>{
  for(const mode of [{row:{due:2}},{stop:true},{conflict:true},{}]){
    const {open,paths}=fixture(mode);
    const actor=Object.keys(mode).length?"buyer":"other";
    const request=open().customer(actor,"start");
    if(mode.row)await assert.rejects(request);
    else assert.equal((await request).state,"blocked");
    assert.deepEqual(paths,[]);
  }
});
test("仅后台可申请全额退款；受理或丢回执均独立查原退款，停收后仍可查",async()=>{
  for(const lostRefund of [false,true]){
    const mode={lostRefund};
    const {open,pay,paths}=fixture(mode);
    await pay();
    assert.equal((await open().customer("buyer","refund")).state,"blocked");
    assert.equal((await open().refund({...approval,amount:2})).state,"blocked");
    assert.equal((await open().refund(approval)).state,"checking");
    mode.stop=true;
    assert.equal((await open().refund()).state,"refunded");
    assert.equal((await pay()).state,"refunded");
    assert.deepEqual(paths.slice(2),["/wx-pay/wxpay_refund","/wx-pay/wxpay_refund_query"]);
  }
});
