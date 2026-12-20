import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {posix} from "node:path";
import {startDesk} from "./checkout_desk.mjs";
import {ownerHandler} from "./checkout_owner.mjs";
import {demoPhone} from "./checkout_phone.mjs";
import {caller} from "./shelf_caller.cjs";

test("仅指定店主可读，即使顾客提供同名字段、切换身份、伪造来源也拒绝",()=>{
  const cfg={appid:"test-app",env:"mock",access:"customers"};
  let user="alice";
  const cloud={getWXContext:()=>({APPID:cfg.appid,OPENID:user,ENV:cfg.env})};
  const context=()=>({environment:{WX_APPID:cfg.appid,WX_OPENID:user}});
  const owner=caller(cfg,cloud,context());
  assert.throws(()=>ownerHandler(cfg,cloud,""));
  const run=ownerHandler(cfg,cloud,owner);
  const before=context();
  const forged={action:"overview",OPENID:user,owner:true,role:"owner"};
  assert.equal(run(forged,before).orders.length,6);
  assert.deepEqual(run({action:"refund"},before),{denied:true});
  user="bob";
  for (const ctx of [before,context(),{}]) {
    assert.deepEqual(run(forged,ctx),{denied:true});
    assert.deepEqual(run({action:"access"},ctx),{denied:true});
  }
});

test("电脑端仅本机、同源、单次确认；不放行其他浏览器，退出与到期失效",async t=>{
  let now=0;
  const {server,confirm}=startDesk(()=>now);
  t.after(()=>server.close());
  await once(server,"listening");
  assert.equal(server.address().address,"127.0.0.1");
  const origin="http://127.0.0.1:"+server.address().port;
  const post=(path,cookie="",extra={})=>fetch(origin+"/"+path,{method:"POST",
    headers:{origin,cookie,"X-Desk":"1",...extra}});
  const login=async()=>{
    const r=await post("login");
    assert.match(r.headers.get("set-cookie"),/HttpOnly; SameSite=Strict/);
    return [r.headers.get("set-cookie").split(";")[0],(await r.json()).code];
  };
  assert.equal((await post("overview")).status,403);
  const [first,a]=await login();
  assert.equal((await post("overview",first)).status,403);
  assert.equal((await post("login")).status,409);
  now+=91000;
  assert(!confirm(a));
  const [second,b]=await login();
  assert(!confirm("no") && confirm(b) && !confirm(b));
  assert.equal((await post("overview",first)).status,403);
  assert.equal((await post("overview",second,{origin:"http://example.org"})).status,403);
  assert.equal((await post("overview",second)).status,200);
  assert.equal((await post("refund",second)).status,404);
  await post("logout",second);
  assert.equal((await post("overview",second)).status,403);
  const [third,c]=await login();
  assert(confirm(c));
  now+=901000;
  assert.equal((await post("overview",third)).status,403);
});

function mockMini(files) {
  let page;
  const routes=[];
  const wx={navigateTo:({url})=>routes.push(url)};
  const app={syncPage(){},source:{},singlePage:false};
  function load(path) {
    const mod={exports:{}};
    const require=name=>load(posix.join(posix.dirname(path),name+".js"));
    new Function("module","Page","getApp","wx","require",files.get(path))(
      mod,p=>page=p,()=>app,wx,require);
    return mod.exports;
  }
  return {routes,app,open(name) {
    load("mini/pages/"+name+".js");
    page.setData=patch=>Object.assign(page.data,patch);
    return page;
  }};
}

for (const role of ["owner","customer"]) test("游客构建与工作台权限："+role,async()=>{
  const files=await demoPhone(role);
  const owner=role==="owner";
  assert.equal(JSON.parse(files.get("project.config.json")).appid,"touristappid");
  assert.equal(JSON.parse(files.get("mini/app.json")).tabBar.list.length,5);
  assert.match(files.get("mini/pages/cart.wxml"),/wx:if="{{deskAccess}}"/);
  assert.match(files.get("mini/source.js"),new RegExp("p1:"+role));
  for(const [name,data] of files) {
    if (typeof data!=="string") continue;
    assert.doesNotMatch(data,/wx\.cloud|wx\.requestPayment|wx\.request\(|shelfCustomer|shelfWish|OPENID/,name);
    if(!owner) assert(!data.includes("A108"));
  }
  const {open,routes,app}=mockMini(files);
  const cart=open("cart");
  cart.reload=()=>true;
  cart.onShow();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(cart.data.deskAccess,owner);
  cart.openDesk();
  assert.deepEqual(routes,owner?["/pages/workbench"]:[]);
  cart.onHide();
  assert(!cart.data.deskAccess);
  app.singlePage=true;
  cart.onShow();
  assert(!cart.data.deskAccess);
  const page=open("workbench");
  await page.onShow();
  assert(!page.data.ready);
  app.singlePage=false;
  await page.onShow();
  assert.equal(page.data.ready,owner);
  assert.equal(page.data.orders.length,owner?6:0);
  if(owner) assert.equal(page.data.total,"67.00");
  page.onHide();
  assert.deepEqual(page.data.orders,[]);
});
