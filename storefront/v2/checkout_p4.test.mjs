import test from "node:test";
import assert from "node:assert/strict";
import {posix} from "node:path";
import {rehearsal} from "./checkout_p4.js";
import {cents,quote} from "./checkout_coupons.mjs";
import {orderDemo} from "./checkout_p4_phone.mjs";

function demo(){
  let time=100000;
  const item={id:"cat",name:"猫粮",code:"9002",spec:"1.5kg",originalPrice:60,discountPrice:49,inStock:true,quantity:10};
  const batch={revision:"one",at:time,find:id=>id===item.id?item:null};
  const tickets=[{user:"a",at:time}];
  const offer={id:1,type:"minus",min:8000,value:1000,stack:true,useStart:time,useEnd:time+3600000,tickets};
  const api=rehearsal({owner:"shop",catalog:()=>batch,wallet:()=>[offer],quote,cents,now:()=>time});
  const who=actor=>(action,args={})=>api.handle(actor,{action,...args});
  const lines=[{id:"cat",qty:2,price:1}];
  return {shop:who("shop"),a:who("a"),b:who("b"),item,batch,offer,lines,api,tick:n=>time+=n};
}

test("选购码只配置购物车，领取不建单、不锁券，其他顾客不得读取或代付",()=>{
  const {shop,a,b,lines,api,item}=demo();
  assert.throws(()=>a("invite",{lines,owner:"shop"}));
  const invite=shop("invite",{lines});
  assert.match(invite.code,/^\d{6}$/);
  assert.deepEqual(a("inspect",invite),{count:2});
  assert.throws(()=>a("preview",invite));
  assert.throws(()=>shop("load",invite));
  item.discountPrice=48;
  const loaded=a("load",invite);
  assert.equal(loaded.lines[0].price,4800);
  assert.deepEqual(a("load",invite),loaded);
  assert(b("load",invite).error);
  assert(b("inspect",invite).error);
  assert.throws(()=>shop("renew",invite));
  assert.deepEqual(a("history"),{links:[],orders:[]});
  assert.equal(api.held("a",1),0);
  loaded.lines[0].qty=1;
  const p=a("preview",loaded);
  assert.equal(p.bill.due,4800);
  p.bill.due=1;
  assert.throws(()=>b("submit",p));
  const order=a("submit",p);
  assert.equal(order.bill.due,4800);
  for(const action of ["cancel","simulate"])assert.throws(()=>b(action,order));
  assert.throws(()=>shop("simulate",order));
  assert.deepEqual(b("history"),{links:[],orders:[]});
});

test("换码、作废与 30 分钟截止；已载入商品不随码过期",()=>{
  const {shop,a,lines,item,tick}=demo();
  const first=shop("invite",{lines}),second=shop("renew",first);
  assert.notEqual(first.code,second.code);
  assert(a("load",first).error);
  assert.throws(()=>a("withdraw",second));
  shop("withdraw",second);
  assert(a("load",second).error);
  const third=shop("invite",{lines});
  item.quantity=1;
  assert.throws(()=>a("load",third),/剩余数量/);
  item.quantity=10;
  tick(1799999);
  const loaded=a("load",third);
  tick(1);
  assert(a("load",third).error);
  assert.equal(a("preview",loaded).bill.due,8800);
});

test("同一预览重试只建一单；并发持券必须重看，模拟付后不重复释放",()=>{
  const {a,b,lines,api,shop}=demo();
  const p=a("preview",{lines}),q=a("preview",{lines});
  assert.equal(b("preview",{lines,user:"a"}).bill.due,9800);
  const order=a("submit",p);
  assert.deepEqual(a("submit",p),order);
  assert.throws(()=>a("submit",q),/重新核对/);
  assert.equal(api.held("a",1),1);
  assert.equal(a("preview",{lines}).bill.due,9800);
  const paid=a("simulate",order);
  assert.equal(paid.status,"paid");
  assert.deepEqual(a("simulate",order),paid);
  assert.deepEqual(shop("cancel",order),paid);
  assert.equal(api.held("a",1),1);
  assert.equal(a("history").orders.length,1);
});

test("超时、撤回和取消释放锁定，变价、过期券或换品不按旧价完成",()=>{
  const {shop,a,lines,tick,item,api,offer,batch}=demo();
  const make=()=>a("submit",a("preview",{lines}));
  const order=make();
  tick(900000);
  assert.equal(a("simulate",order).status,"expired");
  assert.equal(api.held("a",1),0);
  assert.equal(a("cancel",make()).status,"cancelled");
  const before=a("preview",{lines});
  item.discountPrice=50;
  assert.throws(()=>a("submit",before),/重新核对/);
  const pending=make();
  item.spec="500g";
  assert.equal(a("simulate",pending).status,"changed");
  assert.equal(a("history").orders[0].bill.lines[0].spec,"1.5kg");
  const changed=make();
  batch.revision="two";
  assert.equal(a("simulate",changed).status,"changed");
  const last=make();
  offer.useEnd=1;
  assert.equal(a("simulate",last).status,"changed");
  assert.equal(api.held("a",1),0);
});

test("按规格核价，拒绝数量异常、重复行、缺货、无价与过期批次",()=>{
  const {a,lines,item,tick}=demo();
  for(const qty of [-1,0,1.2,"2",11])assert.throws(()=>a("preview",{lines:[{id:"cat",qty}]}));
  assert.throws(()=>a("preview",{lines:[...lines,...lines]}));
  item.minimum=3;
  assert.throws(()=>a("preview",{lines}));
  item.minimum=1;
  item.inStock=false;
  assert.throws(()=>a("preview",{lines}));
  item.inStock=true;
  item.discountPrice=0;
  assert.throws(()=>a("preview",{lines}));
  item.discountPrice=49;
  tick(30*3600000);
  assert.throws(()=>a("preview",{lines}),/更新/);
});

test("仅游客包：按货号生成选购码、顾客用券、取消返还、购物车自选及工作台查单",async()=>{
  const files=await orderDemo();
  assert.equal(JSON.parse(files.get("project.config.json")).appid,"touristappid");
  assert.equal(JSON.parse(files.get("mini/app.json")).tabBar.list.length,5);
  assert(!files.has("mini/owner.png"));
  const markup=files.get("mini/pages/cart.wxml");
  const strip=markup.slice(markup.indexOf('class="scan-strip"'),markup.indexOf('class="scan-side'));
  assert.match(strip,/bindtap="scanNext"[\s\S]*扫码加购[\s\S]*对准货架上的商品码[\s\S]*bindtap="helpPick"[\s\S]*店主帮选[\s\S]*输入店主给的选购码/);
  assert.equal(markup.split("对准货架上的商品码").length,2);
  assert.match(markup,/{{scanMessage}}[\s\S]*undoScan[\s\S]*手动找货/);
  for(const [file,body] of files)if(file.endsWith(".js")){
    for(const [,dep] of body.matchAll(/require\(["'](\.[^"']+)["']\)/g)){
      const target=posix.join(posix.dirname(file),dep);
      assert(files.has(target)||files.has(target+".js"),file+" → "+dep);
    }
  }
  for(const [file,body] of files)if(file.endsWith(".js"))assert(!/wx\.(requestPayment|cloud\.)/.test(body),file);
  const storage=new Map(),modules={};
  const wx={getStorageSync:k=>storage.get(k),setStorageSync:(k,v)=>storage.set(k,v),
    pageScrollTo(){},showModal:options=>options.success?.({confirm:true})};
  const load=k=>modules[k.replace(/^\.\.?\//,"")];
  for(const name of ["sample","checkout_unit","checkout_p4","demo_wallet","basket","desk","order_call","order_view"]){
    const mod={};
    new Function("module","require","wx",files.get("mini/"+name+".js"))(mod,load,wx);
    modules[name]=mod.exports;
  }
  const cat=modules.sample.list({q:"9002"}).items[0];
  const app={lines:{[cat.id]:2},unchecked:new Set()};
  function page(mode,file="orders"){
    let p;
    new Function("require","wx","getApp","Page",files.get("mini/pages/"+file+".js"))(load,wx,()=>app,obj=>p=obj);
    p.setData=patch=>Object.assign(p.data,patch);
    p.onLoad?.({mode});
    return p;
  }
  const event=dataset=>({currentTarget:{dataset}});
  assert.equal(modules.demo_wallet.take(1),"已模拟领取");
  const seller=page("pick");
  await seller.start(seller.visit={});
  clearInterval(seller.timer);
  seller.search({detail:{value:"9002"}});
  assert.equal(seller.data.choices.length,1);
  for(let i=0;i<2;i++)seller.change(event({id:cat.id,by:1}));
  await seller.invite();
  const {code}=seller.data.links[0];
  const wallet=modules.demo_wallet;
  const loaded=wallet.buyer({action:"load",code});
  const customer=page();
  customer.visit={};
  const create=()=>{
    const {key}=wallet.buyer({action:"preview",lines:loaded.lines});
    return wallet.buyer({action:"submit",key});
  };
  const order=create();
  const cart=()=>modules.basket.cart(app.lines).total;
  assert.equal(order.bill.due,8800);
  assert.equal(cart(),"98.00");
  customer.decide(event({id:order.id,action:"cancel"}));
  await new Promise(r=>setImmediate(r));
  assert.equal(cart(),"88.00");
  customer.decide(event({id:create().id,action:"simulate"}));
  await new Promise(r=>setImmediate(r));
  assert.equal(customer.data.orders[0].status,"模拟已付");
  const work=page("","workbench");
  await work.onShow();
  assert.equal(work.data.total,"88.00");
  assert.equal(work.data.orders.length,2);
  assert.equal(app.lines[cat.id],2);
});

test("同一无券自选清单开两页不会重复下单",()=>{
  const {b,lines}=demo();
  const first=b("preview",{lines}),second=b("preview",{lines});
  b("submit",first);
  assert.throws(()=>b("submit",second),/已有待付/);
});

test("购物车实页：取消保留整车，粘贴替换后重置勾选、徽标与扫码撤销，迟到响应不覆盖",async()=>{
  const files=await orderDemo();
  const storage=new Map(),modules={contact:{},checkout_lookup:()=>null,checkout_scan:{}};
  let confirm=false,app,cart,clipboard;
  const wx={getStorageSync:key=>storage.get(key),setStorageSync:(key,v)=>storage.set(key,structuredClone(v)),
    showToast(){},showModal:opts=>opts.success({confirm}),getClipboardData:o=>o.success({data:clipboard})};
  const load=key=>modules[key.replace(/^\.\.?\//,"")];
  const run=(file,mod={})=>new Function("App","getApp","require","wx","module",files.get("mini/"+file+".js"))(
    obj=>app=obj,()=>app,load,wx,mod);
  for(const file of ["sample","source","checkout_unit","checkout_p4","demo_wallet","order_call","basket","checkout_camera","pick_cart","desk"]){
    const mod={};
    run(file,mod);
    modules[file]=mod.exports;
  }
  run("app");
  app.useSource(modules.source.demo);
  const dock={setData:p=>Object.assign(dock,p)};
  app.docks.add(dock);
  modules.share={register:(name,p)=>cart=p};
  run("pages/cart");
  cart.setData=p=>Object.assign(cart.data,p);
  cart.updateHeader=()=>{};
  const id=modules.sample.list({q:"9002"}).items[0].id;
  const original=modules.sample.list({q:"9001"}).items[0].id;
  app.lines[original]=1;
  app.select([original],false);
  await cart.onShow();
  const {seller}=modules.demo_wallet;
  const {code}=seller({action:"invite",lines:[{id,qty:2}]});
  cart.setData({canUndo:true});
  cart.helpPick();
  await cart.loadPick(code);
  assert.deepEqual(app.lines,{[original]:1});
  assert(app.unchecked.has(original)&&cart.data.canUndo);
  assert(!seller({action:"history"}).links[0].claimed);
  confirm=true;
  cart.helpPick();
  clipboard=code;
  cart.pastePick();
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(app.lines,{[id]:2});
  assert.deepEqual(storage.get(app.key),app.lines);
  assert.equal(dock.badge,"2");
  assert.equal(app.unchecked.size,0);
  assert.equal(cart.data.canUndo,false);
  assert.equal(cart.data.total,"98.00");
  assert(!cart.data.pickOpen&&!app.sheetOpen);
  cart.helpPick();
  const late=cart.loadPick(code);
  cart.onHide();
  app.clearCart();
  await late;
  assert.deepEqual(app.lines,{});
  await cart.onShow();
  cart.helpPick();
  cart.typePick({detail:{value:code}});
  await new Promise(r=>setImmediate(r));
  assert.deepEqual(app.lines,{[id]:2});
  cart.onHide();
});
