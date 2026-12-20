import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {caller} from "./shelf_caller.cjs";
import {startDesk} from "./checkout_desk.mjs";
import {trialPhone,trialHandler} from "./checkout_trial.mjs";
import {memoryPair} from "./checkout_pair.mjs";

async function setup(t,transport) {
  let clock=0,user="owner";
  const now=()=>clock;
  const cfg={appid:"wx"+"1".repeat(16),env:"trial-test",start:0};
  const cloud={getWXContext:()=>({APPID:cfg.appid,OPENID:user,ENV:cfg.env})};
  const context=()=>({environment:{WX_OPENID:user,WX_APPID:cfg.appid}});
  cfg.owner=caller({...cfg,access:"customers"},cloud,context());
  const pair=memoryPair(now);
  const handle=trialHandler(cfg,cloud,pair,now);
  const call=data=>handle(data,context());
  const {server,confirm}=startDesk(now,transport||pair);
  t.after(()=>server.close());
  await once(server,"listening");
  const origin="http://127.0.0.1:"+server.address().port;
  const post=(path,cookie="")=>fetch(origin+"/"+path,{method:"POST",headers:{cookie,origin,"X-Desk":"1"}});
  async function login(cookie) {
    const r=await post("login",cookie);
    assert.equal(r.status,200);
    const result=await r.json();
    assert(result.mobile && !confirm(result.code));
    return {code:result.code,cookie:r.headers.get("set-cookie").split(";")[0]};
  }
  return {post,login,call,cfg,advance:ms=>clock+=ms,as:name=>user=name};
}

test("候选手机包通过模拟事件核对登录；不携带店主名单与订单，拒绝后可重试",async t=>{
  const {post,login,call,cfg}=await setup(t);
  const files=await trialPhone(cfg);
  for(const [key,data] of files) if(typeof data==="string") {
    assert(!data.includes(cfg.owner) && !data.includes("A108"),key);
    assert.doesNotMatch(data,/wx\.requestPayment|shelfCustomer|shelfWish|OPENID/,key);
  }
  const wx={cloud:{init(){},async callFunction({name,data}){
    assert.equal(name,"checkoutTrial");
    return {result:await call(data)};
  }}};
  const mod={exports:{}};
  new Function("module","wx",files.get("mini/desk.js"))(mod,wx);
  let page;
  new Function("Page","getApp","require",files.get("mini/pages/workbench.js"))(
    p=>page=p,()=>({}),()=>mod.exports);
  page.setData=patch=>Object.assign(page.data,patch);
  t.after(()=>page.onHide());
  await page.onShow();
  assert(page.data.pairing && page.data.total==="67.00" && !page.data.pending);
  for (const choice of ["reject","approve"]) {
    const {cookie,code}=await login();
    await page.checkPair();
    assert(page.data.pending.code===code);
    assert.equal((await post("overview",cookie)).status,403);
    const decision={currentTarget:{dataset:{choice}}};
    await Promise.all([page.decide(decision),page.decide(decision)]);
    assert(!page.data.pending);
    assert.equal((await post("overview")).status,403);
    const response=await post("overview",cookie);
    if(choice==="reject") assert.equal((await response.json()).reason,"rejected");
    else {
      assert.equal(response.status,200);
      await post("logout",cookie);
      assert.equal((await post("overview",cookie)).status,403);
    }
  }
});

test("第二身份不能查看或确认；旧申请、重复、超时及验收截止后均不放行",async t=>{
  const {post,login,call,advance,as}=await setup(t);
  const request=async()=> (await call({action:"pending"})).pending;
  const approve=item=>call({action:"decide",requestId:item.requestId,choice:"approve"});
  const first=await login();
  const old=await request();
  as("customer");
  for(const action of ["overview","access","pending","decide"])
    assert.deepEqual(await call({action,requestId:old.requestId,choice:"approve",owner:true}),{denied:true});
  as("owner");
  const second=await login(first.cookie);
  assert(!(await approve(old)).accepted);
  const next=await request();
  advance(90000);
  assert(!(await approve(next)).accepted);
  assert.equal((await post("overview",second.cookie)).status,403);
  const third=await login();
  const item=await request();
  const results=await Promise.all([approve(item),approve(item)]);
  assert.equal(results.filter(x=>x.accepted).length,1);
  assert.equal((await post("overview",third.cookie)).status,200);
  advance(7200000);
  assert((await call({action:"access"})).denied);
  assert.equal((await post("overview",third.cookie)).status,403);
});

test("回执错配、断线、退出后迟到不放行",async t=>{
  let n=0,late;
  const {post,login}=await setup(t,{exchange(item){
    assert(!("id" in item));
    if (++n===1) throw Error("offline");
    if (n===2) return {...item,requestId:"other",choice:"approve"};
    return new Promise(resolve=>{late=()=>resolve({...item,choice:"approve"});});
  }});
  for (let i=0;i<2;i++) {
    const {cookie}=await login();
    assert.equal((await (await post("overview",cookie)).json()).reason,"offline");
  }
  const {cookie}=await login();
  await post("logout",cookie);
  late();
  assert.equal((await post("overview",cookie)).status,403);
});
