import test from "node:test";
import assert from "node:assert/strict";
import {orderRehearsal} from "./checkout_p5_orders.mjs";

const lines = [{id:"cat",qty:2}];
const terms = {type:"minus",min:8000,value:1000,cap:0,limit:10,per:1,stack:true,show:true,
  start:1,end:3000000,useStart:1,useEnd:3000000};
const coupon = {openid:"buyer",id:"coupon-one",terms};
const merchant = {appid:"test-app",mchid:"test-shop"};
function setup(overrides = {}) {
  let time = 10000;
  const item = {id:"cat",name:"鲜鸡肉全价猫粮",code:"9002",spec:"1.5kg",originalPrice:60,
    discountPrice:49,inStock:true,quantity:10};
  const dog = {...item,id:"dog",name:"狗粮",code:"9003"};
  const batch = {approved:true,revision:"first",at:time,find:id=>[item,dog].find(p=>p.id===id)};
  const api = orderRehearsal({...merchant,maxDue:50000,maxAge:3600000,now:()=>time,
    catalog:()=>batch,grants:[coupon],...overrides});
  const buy = (cart=lines,user="buyer") => api.submit(user,api.preview(user,cart).key);
  return {...api,buy,item,batch,tick:ms=>time+=ms};
}
function result(intent,state="SUCCESS",transaction="wx-first") {
  const {appid,mchid,out_trade_no,payer,amount} = intent;
  const ids = {appid,mchid,out_trade_no,trade_state:state};
  return state === "SUCCESS" ? {...ids,payer,trade_type:"JSAPI",transaction_id:transaction,
    amount:{...amount,payer_total:amount.total,payer_currency:"CNY"}} : ids;
}

test("服务端重算商品和券；伪造金额、身份及修改返回对象均不影响订单",()=>{
  const api = setup();
  const p = api.preview("buyer",[{id:"cat",qty:2,price:1,discountPrice:1,openid:"other",due:1}]);
  p.bill.due = 1;
  p.bill.lines[0].qty = 9;
  const {order,intent} = api.submit("buyer",p.key);
  assert.match(order.id,/^[0-9a-f]{32}$/);
  assert.equal(order.bill.original,12000);
  assert.equal(order.bill.subtotal,9800);
  assert.equal(order.bill.discounts[0].saved,1000);
  assert.equal(order.bill.due,8800);
  assert.deepEqual(intent,{...merchant,out_trade_no:order.id,amount:{total:8800,currency:"CNY"},
    payer:{openid:"buyer"},until:order.until});
  order.bill.due = 1;
  intent.amount.total = 1;
  const current = api.status("buyer",order.id);
  assert.equal(current.bill.due,8800);
  assert.equal(current.bill.lines[0].qty,2);
  assert.equal(current.openid,undefined);
  assert.equal(current.mchid,undefined);
});

test("结算、查看与取消都要求本人，券仅属于领取人",()=>{
  const api = setup();
  assert.throws(()=>api.preview("",lines));
  const p = api.preview("buyer",lines);
  assert.throws(()=>api.submit("other",p.key));
  const {order} = api.submit("buyer",p.key);
  assert.throws(()=>api.submit("other",p.key));
  assert.throws(()=>api.status("other",order.id));
  assert.throws(()=>api.cancel("other",order.id));
  assert.equal(api.buy(lines,"other").order.bill.due,9800);
});

test("无核准批次、过期、超额、商品无效、换规格、换批及优惠变动均停止建单",()=>{
  for (const patch of [{approved:false},{at:10001},{revision:"next"}]) {
    const api = setup(), p = api.preview("buyer",lines);
    Object.assign(api.batch,patch);
    assert.throws(()=>api.submit("buyer",p.key));
  }
  for (const patch of [{discountPrice:48},{spec:"3kg"},{shortStock:true},{quantity:1},
    {inStock:false},{minimum:3},{discountPrice:0},{discountPrice:"48.001"},{discountPrice:61}]) {
    const api = setup(), p = api.preview("buyer",lines);
    Object.assign(api.item,patch);
    assert.throws(()=>api.submit("buyer",p.key));
  }
  for (const cart of [[],[...lines,...lines],[{id:"cat",qty:1.1}],[{id:"cat",qty:0}],[{id:"wrong",qty:1}]])
    assert.throws(()=>setup().preview("buyer",cart));
  assert.throws(()=>setup({maxDue:8799}).buy());
  const api = setup({maxAge:500});
  api.tick(500);
  assert.throws(()=>api.buy());
  const soon = setup({grants:[{...coupon,terms:{...terms,end:5000,useEnd:11000}}]});
  const p = soon.preview("buyer",lines);
  soon.tick(1000);
  assert.throws(()=>soon.submit("buyer",p.key),/重新核对/);
  assert.equal(soon.buy().order.bill.due,9800);
});

test("两个窗口顺序不同，连点、到账后重放均只产生一个支付指令",()=>{
  const api = setup(), cart = [...lines,{id:"dog",qty:1}];
  const p = api.preview("buyer",cart), other = api.preview("buyer",cart.reverse());
  const {order,intent} = api.submit("buyer",p.key);
  assert.deepEqual(api.submit("buyer",p.key),{order});
  assert.deepEqual(api.submit("buyer",other.key),{order});
  assert.throws(()=>api.buy(cart),/待确认/);
  assert.equal(api.applyVerifiedQuery(order.id,result(intent)).action,"pay_and_redeem");
  assert.equal(api.applyVerifiedQuery(order.id,result(intent)).action,"unchanged");
  assert.equal(api.submit("buyer",p.key).intent,undefined);
  assert.equal(api.submit("buyer",other.key).order.status,"paid");
  assert.equal(api.preview("buyer",lines).bill.due,9800);
});

test("首单待付期间另开的同车结算页，到账后再点也不能收第二次",()=>{
  const api = setup({grants:[]});
  const {order,intent} = api.buy();
  const late = api.preview("buyer",lines);
  assert.throws(()=>api.submit("buyer",late.key),/待确认/);
  api.applyVerifiedQuery(order.id,result(intent));
  const replay = api.submit("buyer",late.key);
  assert.equal(replay.intent,undefined);
  assert.equal(replay.order.id,order.id);
  assert.equal(replay.order.status,"paid");
  assert.notEqual(api.buy().order.id,order.id);
});

test("不同购物车争同一张券，后提交的必须重新确认；未付未知、超时、要求关单均不释放",()=>{
  const api = setup();
  const other = api.preview("buyer",[{id:"dog",qty:2}]);
  const {order,intent} = api.buy();
  assert.throws(()=>api.submit("buyer",other.key),/重新核对/);
  api.tick(900000);
  assert.equal(api.status("buyer",order.id).confirming,true);
  assert.equal(api.applyVerifiedQuery(order.id,null).action,"query_again");
  assert.equal(api.preview("buyer",lines).bill.due,9800);
  assert.equal(api.applyVerifiedQuery(order.id,result(intent,"NOTPAY")).action,"request_close");
  assert.equal(api.preview("buyer",lines).bill.due,9800);
  assert.throws(()=>api.buy(),/待确认/);
  assert.equal(api.applyVerifiedQuery(order.id,result(intent,"CLOSED")).action,"close_and_release");
  assert.equal(api.buy().order.bill.due,8800);
  assert.equal(api.applyVerifiedQuery(order.id,result(intent,"CLOSED")).action,"unchanged");
  assert.equal(api.preview("buyer",lines).bill.due,9800);
});

test("取消申请后仍可能到账；关闭新单不妨碍旧单核对；重复交易号不能给第二单核销",()=>{
  const api = setup();
  const {order,intent} = api.buy();
  assert.equal(api.cancel("buyer",order.id).confirming,true);
  assert.equal(api.applyVerifiedQuery(order.id,result(intent,"NOTPAY")).action,"request_close");
  const second = api.buy(lines,"other");
  api.batch.approved = false;
  assert.throws(()=>api.buy());
  assert.equal(api.applyVerifiedQuery(order.id,result(intent)).action,"pay_and_redeem");
  assert.equal(api.applyVerifiedQuery(second.order.id,result(second.intent)).reason,"transaction_reused");
  assert.equal(api.status("other",second.order.id).status,"review");
  assert.equal(api.status("buyer",order.id).status,"paid");
});

test("两个可叠加券逐张锁定；异常结果不记到账、不放券，后续通知不能自动覆盖复核",()=>{
  const rate = {...coupon,id:"rate",terms:{...terms,type:"rate",min:10000,value:90,cap:2000}};
  const api = setup({grants:[coupon,rate]});
  const cart = [{id:"cat",qty:3}];
  const {order,intent} = api.buy(cart);
  assert.equal(order.bill.due,12230);
  assert.equal(api.preview("buyer",cart).bill.due,14700);
  const mismatch = result(intent);
  mismatch.amount.total = 1;
  assert.equal(api.applyVerifiedQuery(order.id,mismatch).action,"manual_review");
  assert.equal(api.applyVerifiedQuery(order.id,result(intent,"CLOSED")).action,"manual_review");
  assert.equal(api.status("buyer",order.id).status,"review");
  assert.equal(api.preview("buyer",cart).bill.due,14700);
});
