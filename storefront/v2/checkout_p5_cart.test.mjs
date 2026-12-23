import test from "node:test";
import assert from "node:assert/strict";
import {orderDemo} from "./checkout_p4_phone.mjs";
import {installCartCheckout} from "./checkout_p5_cart_phone.mjs";
import {orderRehearsal} from "./checkout_p5_orders.mjs";
import {wireCloud} from "./checkout_p4_cloud_phone.mjs";
import {cloudCoupons} from "./checkout_p3_phone.mjs";
import {withWorkbench} from "./checkout_phone.mjs";
import {demo} from "./checkout_banners_phone.mjs";
import {defaults} from "./checkout_banners.mjs";

test("云版订单页：空车入口、代客选货、实付明细、店主二次确认与丢回执后刷新",async()=>{
  const base=await withWorkbench(await demo(defaults()),"");
  base.set("mini/source.js",base.get("mini/source.js").replace("p2:scan-demo","p3:banner-demo"));
  const files=await installCartCheckout(await wireCloud(cloudCoupons(base),"sandbox"),{env:"sandbox"});
  assert.match(files.get("mini/pages/cart.wxml"),/我的订单/);
  assert.match(files.get("mini/pages/workbench.wxml"),/订单管理/);
  assert.doesNotMatch(files.get("mini/pages/workbench.wxml"),/模拟/);
  assert.match(files.get("mini/pages/picker.wxml"),/生成选购码/);
  assert.doesNotMatch(files.get("mini/pages/picker.wxml"),/模拟付款 \{\{/);
  for(const [k,body] of files)if(k.endsWith(".js"))new Function(body);
  const order={id:"a".repeat(32),status:"paid",createdAt:1800000000000,
    receipt:{confirmedAt:1800000010000,amount:1},bill:{original:9800,subtotal:9800,due:1,
      lines:[{id:"cat",name:"猫粮",spec:"1.5kg",code:"9001",qty:2,unit:"袋",price:4900}],
      discounts:[{label:"验收券",saved:9799}]}};
  let yes=false,page,modal;
  const calls=[],wx={setNavigationBarTitle(){},showToast(){},showModal(o){modal=o;o.success({confirm:yes});},
    cloud:{init(){},async callFunction({data}){
      calls.push(data);
      if(data.action==="recheckPayment"){
        order.status="closed";
        delete order.recheck;
        order.releasedCount=1;
        return {result:{order}};
      }
      if(data.action==="confirmPickup"){order.pickedUpAt=1800000030000;throw Error("lost");}
      if(data.action==="refundReturned"){
        order.status="refunding";
        return {result:{order}};
      }
      const shop=data.action==="shopOrders";
      return {result:{orders:[order],more:false,canManage:shop,canPickup:shop,canRefund:shop}};
    }}};
  const service={},view={};
  new Function("wx","module",files.get("mini/cart_service.js"))(wx,service);
  new Function("module","require",files.get("mini/order_view.js"))(view,()=>({}));
  new Function("Page","wx","require",files.get("mini/pages/orders.js"))(p=>page=p,wx,
    path=>path==="../order_view"?view.exports:service.exports);
  page.setData=patch=>Object.assign(page.data,patch);
  page.onLoad({});
  await page.onShow();
  const e={currentTarget:{dataset:{id:order.id}}};
  page.toggle(e);
  assert.equal(page.data.orders[0].bill.due,"¥0.01");
  assert.equal(page.data.orders[0].state,"待自提");
  await page.pickup(e);
  await page.refund(e);
  page.onLoad({mode:"shop"});
  await page.onShow();
  await page.pickup(e);
  assert.equal(calls.length,2);
  yes=true;
  await Promise.all([page.pickup(e),page.pickup(e)]);
  assert.deepEqual(calls[2],{action:"confirmPickup",orderId:order.id});
  assert.match(page.data.error,/勿重复交货/);
  await page.refresh();
  assert.equal(page.data.orders[0].state,"已提货");
  await page.pickup(e);
  assert.deepEqual(calls.map(c=>c.action),["myOrders","shopOrders","confirmPickup","shopOrders"]);
  yes=false;
  await page.refund(e);
  assert.match(modal.title,/¥0\.01/);
  assert.match(modal.content,/已收回商品/);
  assert.equal(calls.length,4);
  yes=true;
  await Promise.all([page.refund(e),page.refund(e)]);
  assert.deepEqual(calls[4],{action:"refundReturned",orderId:order.id});
  assert.equal(page.data.orders[0].state,"退款处理中");
  await page.refund(e);
  assert.equal(calls.length,5);
  order.status="refunded";
  order.refund={confirmedAt:1800000040000,returned:1,expired:0};
  page.onLoad({});
  await page.refresh();
  assert.equal(page.data.orders[0].state,"已全额退款");
  assert.match(page.data.orders[0].couponResult,/已退回 1 张券/);
  assert.equal(page.data.canRefund,false);
  delete order.receipt;
  delete order.refund;
  delete order.pickedUpAt;
  order.status="pending";
  order.until=1800000900000;
  await page.refresh();
  assert.match(page.data.orders[0].paymentHint,/付款截止/);
  order.status="review";
  order.recheck="ready";
  await page.refresh();
  await page.recheck(e);
  assert.equal(calls.at(-1).action,"myOrders");
  page.onLoad({mode:"shop"});
  await page.refresh();
  assert.match(files.get("mini/pages/orders.wxml"),/bindtap="recheck"/);
  await Promise.all([page.recheck(e),page.recheck(e)]);
  assert.deepEqual(calls.filter(c=>c.action==="recheckPayment"),[{action:"recheckPayment",orderId:order.id}]);
  assert.equal(page.data.orders[0].state,"已关闭");
  assert.match(page.data.orders[0].paymentHint,/解除 1 张券/);
  assert.equal(page.data.orders[0].canRecheck,false);
  page.onUnload();
});

async function fixture(){
  const files=await orderDemo();
  await assert.rejects(installCartCheckout(files),/独立购物车/);
  files.set("mini/cart_service.js","module.exports=()=>{throw Error('offline')};");
  await installCartCheckout(files,{env:"offline-unit"});
  assert.doesNotMatch(files.get("mini/pick_cart.js"),/simulate/);
  assert.match(files.get("mini/pages/cart.wxml"),/去结算 · ¥{{total}}/);
  const storage=new Map(),modules={contact:{},checkout_lookup:()=>null,checkout_scan:{}};
  const calls=[],launches=[],messages=[],opts={confirm:true,paid:true};
  let app,cart;
  const wx={getStorageSync:k=>storage.get(k),setStorageSync(k,v){
    if(opts.full&&k.endsWith(":checkout-p5"))throw Error("full");
    storage.set(k,structuredClone(v));
  },showToast:o=>messages.push(o.title),showModal(o){
    opts.duringModal?.();
    o.success({confirm:opts.confirm});
  },requestPayment(params){
    launches.push(params);
    opts.duringPayment?.();
    if(opts.cancel)params.fail();else params.success();
  }};
  const load=k=>modules[k.replace(/^\.\.?\//,"")];
  const run=(file,mod={})=>new Function("App","getApp","require","wx","module","exports",
    files.get("mini/"+file+".js"))(o=>app=o,()=>app,load,wx,mod,mod.exports);
  for(const file of ["sample","source","checkout_unit","checkout_p4","demo_wallet","order_call","basket",
    "checkout_camera","pick_cart","desk","checkout_p5_cart","checkout_p5_cashier","cart_service"]){
    const mod={exports:{}};
    run(file,mod);
    modules[file]=mod.exports;
  }
  const {cashier}=modules.checkout_p5_cashier;
  modules.checkout_p5_cashier.cashier=o=>cashier({...o,wait:async()=>{}});
  run("app");
  app.useSource(modules.source.demo);
  const {sample,demo_wallet:wallet}=modules;
  const id=sample.list({q:"9002"}).items[0].id,other=sample.list({q:"9001"}).items[0].id;
  wallet.take(1);
  const start=Date.now()-1000,end=start+3600000;
  const terms={type:"minus",min:8000,value:1000,cap:0,limit:1,per:1,stack:true,show:true,
    start,end,useStart:start,useEnd:end};
  const book=orderRehearsal({appid:"fake-app",mchid:"fake-shop",maxAge:3600000,maxDue:10000,
    grants:[{id:"ticket",openid:"buyer",terms}],
    catalog:()=>({at:start,approved:true,revision:"demo",find:sample.find})});
  wx.cloud={init(){},async callFunction({name,config,data}){
    assert.equal(name,"checkoutP5CartOrder");
    assert.equal(config.env,"offline-unit");
    const {action,...fields}=data;
    return {result:await handle(action,fields)};
  }};
  async function handle(action,data){
    calls.push({action,data});
    if(action==="preview"){
      const quote=book.preview("buyer",data.lines);
      opts.change?.(quote.bill);
      return quote;
    }
    if(action==="submit"){
      const {order}=book.submit("buyer",data.key);
      if(opts.lost)throw Error("lost");
      return {order,launch:{timeStamp:"1",nonceStr:"offline",package:"prepay_id=test",signType:"RSA",paySign:"test"}};
    }
    assert.equal(action,"resolve");
    if(opts.offline)throw Error("offline");
    const ref=book.resolveDraft("buyer",data.key);
    if(opts.paid)book.applyVerifiedQuery(ref,{appid:"fake-app",mchid:"fake-shop",out_trade_no:ref,
      payer:{openid:"buyer"},trade_type:"JSAPI",trade_state:"SUCCESS",transaction_id:"one",
      amount:{total:8800,payer_total:8800,currency:"CNY",payer_currency:"CNY"}});
    const order=book.status("buyer",ref);
    if(opts.wrong&&order.receipt)order.receipt.amount=1;
    return {order};
  };
  modules.share={register:(name,p)=>cart=p};
  run("pages/cart");
  cart.setData=patch=>{
    for(const [key,value] of Object.entries(patch)){
      const index=/^lines\[(\d+)\]$/.exec(key);
      if(index)cart.data.lines[index[1]]=value;
      else cart.data[key]=value;
    }
  };
  cart.updateHeader=()=>{};
  app.lines={[id]:2,[other]:1};
  app.select([other],false);
  await cart.onShow();
  assert.equal(cart.data.total,"88.00");
  return {cart,app,id,other,opts,calls,storage,messages,launches,wallet,service:modules.cart_service};
}

test("购物车只向专用入口发送选中行或原结算引用，不能指定付款人、金额或退款",async()=>{
  const {service,id,calls}=await fixture();
  const {key}=await service("preview",{lines:[{id,qty:2,price:1}],openid:"other"});
  assert.deepEqual(calls[0].data,{lines:[{id,qty:2}]});
  await assert.rejects(service("refund",{key}));
  await service("submit",{key,amount:1,payer:"other"});
  await service("resolve",{key,amount:1,approved:true});
  assert.deepEqual(calls.slice(1),[{action:"submit",data:{key}},{action:"resolve",data:{key}}]);
});

test("自选：只送勾选规格与数量，双击只调一次，查到账后保留未勾选商品",async()=>{
  const {cart,app,id,other,calls,launches,storage,messages}=await fixture();
  await Promise.all([cart.checkout(),cart.checkout()]);
  assert.deepEqual(calls.map(c=>c.action),["preview","submit","resolve"]);
  assert.deepEqual(calls[0].data,{lines:[{id,qty:2}]});
  assert.deepEqual(Object.keys(calls[1].data),["key"]);
  assert.equal(launches.length,1);
  assert.match(messages.at(-1),/已付款 ¥88.00/);
  assert.deepEqual(app.lines,{[other]:1});
  assert.deepEqual(storage.get(app.key),app.lines);
  assert(app.unchecked.has(other));
});

test("店主帮选：载入后走相同收银台，微信取消不能代替查单，付款中变更不清空",async()=>{
  const {cart,app,id,wallet,opts,launches,messages}=await fixture();
  const {code}=wallet.seller({action:"invite",lines:[{id,qty:2}]});
  cart.helpPick();
  await cart.loadPick(code);
  assert.deepEqual(app.lines,{[id]:2});
  opts.cancel=true;
  opts.duringPayment=()=>app.lines[id]++;
  await cart.checkout();
  assert.equal(launches.length,1);
  assert.equal(app.lines[id],3);
  assert.match(messages.at(-1),/已付款.*核对购物车/);
});

test("确认前取消、同总价换规格或换券、确认时改数量、存储失败均不提交",async()=>{
  for(const kind of ["cancel","spec","coupon","qty","full"]){
    const {cart,app,id,opts,calls,launches}=await fixture();
    if(kind==="cancel")opts.confirm=false;
    if(kind==="spec")opts.change=b=>b.lines[0].spec="不同规格";
    if(kind==="coupon")opts.change=b=>b.discounts[0].label="另一张券";
    if(kind==="qty")opts.duringModal=()=>app.lines[id]++;
    if(kind==="full")opts.full=true;
    await cart.checkout();
    assert.deepEqual(calls.map(c=>c.action),["preview"],kind);
    assert.equal(launches.length,0);
  }
});

test("提交回执丢失、离线后回到购物车只查原单，不重新付款",async()=>{
  const {cart,app,id,calls,opts,launches}=await fixture();
  opts.lost=opts.offline=true;
  await cart.checkout();
  assert.match(cart.data.paymentHint,/确认中/);
  assert.equal(app.lines[id],2);
  opts.offline=false;
  cart.onHide();
  await cart.onShow();
  await new Promise(r=>setImmediate(r));
  assert(!app.lines[id]);
  assert.equal(launches.length,0);
  assert(calls.slice(2).every(c=>c.action==="resolve"&&c.data.key===calls[1].data.key));
});

test("手机报成功但后台待付，或到账凭据金额不符，不清车、不再次申请付款",async()=>{
  const {cart,app,id,opts,calls,launches}=await fixture();
  opts.paid=false;
  await cart.checkout();
  assert.equal(app.lines[id],2);
  assert.match(cart.data.paymentHint,/确认中/);
  opts.paid=opts.wrong=true;
  await cart.checkout();
  assert.equal(app.lines[id],2);
  assert.match(cart.data.paymentHint,/店主核对/);
  assert.equal(launches.length,1);
  assert.equal(calls.filter(c=>c.action==="submit").length,1);
});
