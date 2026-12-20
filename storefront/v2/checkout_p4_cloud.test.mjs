import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {run} from "./checkout_p4_cloud.cjs";
import * as rules from "./checkout_coupons.mjs";
import {wireCloud} from "./checkout_p4_cloud_phone.mjs";
import {cloudCoupons} from "./checkout_p3_phone.mjs";
import {withWorkbench} from "./checkout_phone.mjs";
import {demo} from "./checkout_banners_phone.mjs";
import {defaults} from "./checkout_banners.mjs";

const start=Date.UTC(2026,11,20);
function setup(sku="cat"){
  const cfg={appid:"fixture",env:"sandbox",owner:createHash("sha256").update("fixture:sandbox:store").digest("hex"),
    batch:"b".repeat(32),start};
  let now=cfg.start;
  const initial={rev:0,applicants:[],requests:[],offers:[{type:"minus",id:1,show:true,limit:1,per:1,
    tickets:[],start,end:start+7200000,useStart:start,useEnd:start+7200000,value:1000,min:8000}]};
  let row={rev:0,payload:JSON.stringify(initial)};
  const table={where:filter=>{
    assert.equal(filter._id,cfg.batch);
    return {
      get:async()=>({data:[{...row}]}),
      update:async({data})=>{
        if(filter.rev!==row.rev)return {stats:{updated:0}};
        row=data;
        return {stats:{updated:1}};
      }
    };
  }};
  const sample={find:id=>id===sku?{name:"猫粮",spec:"1.5kg",id,originalPrice:60,discountPrice:49,quantity:10,inStock:true}:null};
  const call=(openid,context=openid)=>(action,args={})=>run(cfg,{
    getWXContext:()=>({APPID:cfg.appid,OPENID:openid,ENV:cfg.env}),
    database:()=>({collection:key=>{assert.equal(key,"checkout_p4_trial02");return table;}})
  },{environment:{WX_OPENID:context,WX_APPID:cfg.appid}},{action,...args},sample,rules,()=>now);
  return {call,tick:n=>now+=n,owner:call("store"),guest:call("new"),other:call("old")};
}
const lines=[{id:"cat",qty:2,price:1}];
test("跨调用限速，五次错误后暂停，本批之外及旧接单入口不可用",async()=>{
  const {owner,guest,other,tick}=setup();
  await owner("approve",await guest("register"));
  const invite=await owner("invite",{request:"draft009",lines});
  for(let n=0;n<5;n++)assert((await guest(n%2?"inspect":"load",{code:"bad"})).error);
  assert.match((await guest("load",invite)).error,/过多/);
  assert((await other("load",invite)).denied);
  for(const action of ["request","confirm","send"])assert((await guest(action,invite)).denied);
  tick(60000);
  assert.equal((await guest("load",invite)).count,2);
});
test("新登记必须经店主确认，拒绝伪造、第三人和到期请求",async()=>{
  const {call,owner,guest,other,tick}=setup();
  assert((await call("store","new")("access")).denied);
  assert((await call("")("access")).denied);
  assert((await other("history",{owner:true})).denied);
  const r=await guest("register");
  assert.deepEqual(await guest("register"),r);
  assert((await guest("approve",r)).denied);
  assert((await guest("wallet")).denied);
  assert((await owner("approve",r)).approved);
  assert((await guest("access")).customer);
  for(const action of ["approve","register","wallet","history","simulate","preview","overview"])
    assert((await other(action,{...r,actor:"store"})).denied);
  assert((await guest("invite",{lines,owner:true})).denied);
  tick(7200000);
  assert((await owner("overview")).denied);
  assert((await guest("access")).denied);
});
test("双端跨调用：生成选购码、领取、云端锁券、重复提交、撤销和模拟付款",async()=>{
  const {owner,guest,other,tick}=setup();
  await owner("approve",await guest("register"));
  const [first,second]=await Promise.all([1,2].map(()=>guest("take",{id:1})));
  assert.equal([first,second].filter(r=>r.items).length,1);
  const request={request:"draft001",lines};
  const invite=await owner("invite",request);
  assert.deepEqual(await owner("invite",request),invite);
  assert((await guest("invite",request)).denied);
  assert((await other("load",invite)).denied);
  assert((await guest("request",invite)).denied);
  assert((await guest("history")).links.length===0);
  assert((await guest("preview",invite)).denied);
  assert.equal((await guest("inspect",invite)).count,2);
  const picked=await guest("load",invite);
  assert.equal((await guest("history")).orders.length,0);
  const p=await guest("preview",{lines:picked.lines});
  const q=await guest("preview",{lines});
  const both=await Promise.all([guest("submit",{key:p.key,due:1}),guest("submit",{key:q.key})]);
  const created=both.find(r=>r.id);
  assert.equal(both.filter(r=>r.id).length,1);
  assert.equal(created.bill.due,8800);
  assert.equal((await guest("wallet")).items[0].reserved,1);
  assert.equal((await guest("submit",both[0].id?p:q)).id,created.id);
  assert((await owner("simulate",created)).error);
  await owner("cancel",created);
  assert.equal((await guest("wallet")).items[0].reserved,0);
  const self=await guest("submit",await guest("preview",{lines}));
  tick(900000);
  assert.equal((await guest("simulate",self)).status,"expired");
  const pending=await guest("submit",await guest("preview",{lines}));
  const paid=await guest("simulate",pending);
  assert.deepEqual(await guest("simulate",pending),paid);
  assert.equal((await owner("overview")).orders[0].status,"paid");
  assert.equal((await guest("preview",{lines})).bill.due,9800);
});

test("真实页面代码经模拟云调用完成两人登记、选购码载入、核价、模拟付款、工作台查单",async t=>{
  // Both generated pages must use the same clock as the simulated cloud.
  t.mock.method(Date,"now",()=>start);
  const base=await withWorkbench(await demo(defaults()),"");
  base.set("mini/source.js",base.get("mini/source.js").replace("p2:scan-demo","p3:banner-demo"));
  const files=await wireCloud(cloudCoupons(base),"sandbox");
  const sample={};
  new Function("module",files.get("mini/sample.js"))(sample);
  const id=sample.exports.list({q:"9002"}).items[0].id;
  const {guest,owner}=setup(id);
  assert(!files.has("mini/checkout_p4.js"));
  const tick=()=>new Promise(r=>setImmediate(r));
  function phone(call){
    const app={lines:{},source:{},unchecked:new Set(),select(){},overlay(){},snapshots:{}};
    const wx={setStorageSync(){},navigateTo:o=>{app.to=o.url;},showToast(){},cloud:{init(){},callFunction:async({data})=>({result:await call(data.action,data)})},
      showModal:o=>o.success({confirm:true}),pageScrollTo(){}};
    const modules={};
    const load=key=>modules[key.replace(/^\.\.?\//,"")];
    for(const name of ["desk","order_call","demo_wallet","sample","checkout_unit","order_view","source","basket"]){
      const mod={};
      new Function("module","require","wx",files.get("mini/"+name+".js"))(mod,load,wx);
      modules[name]=mod.exports;
    }
    modules.checkout_camera={reset(){}};
    const mod={};
    new Function("module","require","wx","getApp",files.get("mini/pick_cart.js"))(mod,load,wx,()=>app);
    const cart={...mod.exports,data:{},details:new Map(),visit:{},setData(p){Object.assign(this.data,p);},
      async reload(){this.setData(modules.basket.cart(app.lines));},onShow(){}};
    function page(name){
      let p;
      new Function("Page","require","wx","getApp",files.get("mini/pages/"+name+".js"))(x=>p=x,load,wx,()=>({}));
      p.setData=patch=>Object.assign(p.data,patch);
      p.onLoad?.({});
      return p;
    }
    return {page,app,cart,wallet:modules.demo_wallet};
  }
  const event=dataset=>({currentTarget:{dataset}});
  const shop=phone(owner),buyer=phone(guest);
  const a=buyer.page("access"),b=shop.page("access");
  a.register();
  await tick();
  await b.refresh();
  assert.equal(b.data.applications[0],a.data.phrase);
  b.approve(event({phrase:a.data.phrase}));
  await tick();
  await a.refresh();
  assert(a.data.customer);
  await buyer.wallet.take(1);
  const s=shop.page("orders"),c=buyer.page("orders");
  try{
    s.onShow();
    await tick();
    const product=id;
    s.selected.set(product,2);
    await s.invite();
    const {code}=s.data.links[0];
    assert.match(code,/^\d{6}$/);
    buyer.cart.helpPick();
    await buyer.cart.loadPick(code);
    assert.deepEqual(buyer.app.lines,{[product]:2});
    assert.equal((await guest("history")).orders.length,0);
    await buyer.cart.checkout();
    assert.equal(buyer.app.to,"/pages/orders");
    c.onShow();
    await tick();
    assert.equal(c.data.orders[0].receipt.due,"¥88.00");
    const desk=shop.page("workbench");
    await desk.onShow();
    assert.equal(desk.data.total,"88.00");
    assert.equal(desk.data.orders[0].status,"模拟已付");
  }finally{s.onHide();c.onHide();}
});
