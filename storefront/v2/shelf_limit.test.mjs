import test from "node:test";
import assert from "node:assert/strict";
import {reserve,submit} from "./shelf_limit.cjs";
import {accessFor} from "./shelf_customer_sync.mjs";
import {customerPhone} from "./shelf_customer.mjs";

const cfg={appid:"wx"+"a".repeat(16),env:"xingban-pet-"+"b".repeat(17),access:"customers",bucket:"cloud://test.example"};
const id=n=>"wish-"+String(n).padStart(32,"0");
const now=Date.parse("2026-12-17T12:00:00+08:00");
function fake() {
  const data=new Map();
  return {
    async latest(folder) {
      return data.get([...data.keys()].filter(k=>k.startsWith(folder)).sort()[0])||[];
    },
    async create(k,v) {
      if (data.has(k)) return false;
      data.set(k,v);
      return true;
    }
  };
}
test("同一微信跨实例抢占：20 条并发只收两条，重试不重复占用，互不串号",async()=>{
  const store=fake();
  const results=await Promise.all(Array.from({length:20},(_,n)=>reserve(store,"a",id(n),now)));
  assert.equal(results.filter(r=>r.limited==="minute").length,18);
  const key=id(results.findIndex(r=>r.at));
  assert.deepEqual(await reserve(store,"a",key,now+500),{at:now});
  assert.deepEqual(await reserve(store,"b",id(30),now),{at:now});
  assert.equal((await reserve(store,"a",id(30),now+59999)).limited,"minute");
  assert.equal((await reserve(store,"a",id(30),now+60000)).at,now+60000);
});
test("北京零点重置十条日限，仍检查最近一分钟",async()=>{
  const store=fake(),midnight=now+43200000;
  for(let n=1;n<=10;n++)assert.ok((await reserve(store,"a",id(n),midnight-310000+Math.floor((n-1)/2)*75000)).at);
  assert.equal((await reserve(store,"a",id(11),midnight-1)).limited,"day");
  assert.equal((await reserve(store,"a",id(11),midnight)).limited,"minute");
  assert.ok((await reserve(store,"a",id(11),midnight+50000)).at);
});
test("只对已验证的有效提交计数，存储异常不入队，回执查询不计数",async()=>{
  const context={environment:{WX_OPENID:"owner",WX_APPID:cfg.appid}};
  const store=fake(),writes=new Map();
  const cloud={getWXContext:()=>({APPID:cfg.appid,OPENID:"owner",ENV:cfg.env}),
    async uploadFile({cloudPath,fileContent}) {
      writes.set(cloudPath,fileContent);
      return {fileID:cfg.bucket+"/"+cloudPath};
    }};
  const event={action:"submit",text:"豆腐猫砂",id:id(1)};
  const offline=()=>{throw Error("offline")};
  assert.deepEqual(await submit(cfg,cloud,event,{},now,offline),{denied:true});
  assert.deepEqual(await submit(cfg,cloud,{...event,text:""},context,now,offline),{denied:true});
  await assert.rejects(submit(cfg,cloud,event,context,now,offline));
  assert.equal(writes.size,0);
  const send=text=>submit(cfg,cloud,{...event,text},context,now,()=>store);
  const first=await send(event.text);
  assert.ok(first.queued);
  assert.deepEqual(await send(event.text),first);
  assert.ok((await send("改了内容")).queued);
  assert.equal((await send("第三条")).limited,"minute");
  assert.equal(writes.size,2);
  assert.ok((await submit(cfg,cloud,{...event,action:"status",receipt:first.receipt},context,now,offline)).queued);
});
test("自动换批不改变准入，顾客版限流保留留言",async()=>{
  assert.equal(accessFor({},"--follow"),"members");
  assert.equal(accessFor({},"--promote"),"customers");
  assert.equal(accessFor(cfg,"--follow"),"customers");
  assert.throws(()=>accessFor(cfg,"--promote"));
  assert.throws(()=>accessFor({access:"other"},"--follow"));
  const phone=await customerPhone(cfg,"customers");
  const wx={cloud:{init(){},callFunction:async({data})=>({result:{id:data.id,limited:"minute"}})}};
  const mod={};
  new Function("module","wx",phone.get("mini/source.js"))(mod,wx);
  const app={source:mod.exports.selectSource()};
  let page;
  new Function("require","Page","getApp","wx",phone.get("mini/pages/wish.js"))(
    ()=>({normalizeWish:x=>x}),p=>page=p,()=>app,wx);
  page.setData=patch=>Object.assign(page.data,patch);
  page.data.wish="猫砂";
  await page.save();
  assert.equal(page.data.wish,"猫砂");
  assert.match(page.data.hint,/一分钟/);
  assert.equal(page.data.sending,false);
});
