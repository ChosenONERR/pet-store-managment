import assert from "node:assert/strict";
import test from "node:test";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtemp, mkdir, readFile } from "node:fs/promises";
import { once } from "node:events";
import { sha } from "./cloud_catalog.mjs";
import { openPrivateStore } from "./cloud_store.mjs";
import { inbox } from "./cloud_wishes.mjs";
import { service } from "./cloud_service.mjs";
import { tick, deliverOnce, notice, recordNotice } from "./store_bridge.mjs";
import { storeSource } from "./store_source.mjs";
import { wishCandidate } from "./shelf_wish_candidate.mjs";
import { createRequire } from "node:module";
const at = Date.parse("2026-12-14T05:00:00Z"), day = "2026-12-14";
const id = "p-" + "5".repeat(39);
test("商城告警或恢复私信暂时失败时保留上次回执，下轮用同一键重试", async () => {
  const keys = [];
  const fail = async (_, key) => { keys.push(key); throw Error("offline"); };
  const send = async (_, key) => keys.push(key);
  const issue = {day, inspected:at, issues:["凌晨同步未通过或缺少回执"]};
  const failed = await recordNotice(issue, {}, fail);
  assert.equal(failed.noticeFailed, true);
  assert.equal(failed.alert, undefined);
  const sent = await recordNotice({...failed}, failed, send);
  assert.equal(sent.noticeFailed, undefined);
  assert.ok(sent.alert);
  await recordNotice(issue, sent, send);
  assert.deepEqual(keys, [sent.alert, sent.alert]);
  const healthy = {day, inspected:at+60000, issues:[]};
  const pending = await recordNotice(healthy, sent, fail);
  assert.equal(pending.alert, sent.alert);
  const recovered = await recordNotice(healthy, pending, send);
  assert.equal(recovered.alert, "");
  assert.equal(recovered.since, healthy.inspected);
  assert.equal(keys.length, 4);
  assert.equal(keys[2], keys[3]);
});
const bytes = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA","base64");
function packet(price, time=at, picture=bytes) {
  const hash = sha(picture);
  const doc = { version:1,date:day,tree:[["猫粮",[]]],rows:[{
    id,brand:"样例",name:"模拟猫粮",category:"猫粮",spec:"1kg",code:"1234",paths:["猫粮"],
    quantity:3,rank:10,discountPrice:null,originalPrice:price,group:null,single:true,
    thumb:hash,gallery:[hash],shelf:1
  }]};
  return { doc,key:sha(JSON.stringify(doc)),at:time,image:()=>picture };
}
async function setup(t, catalogOnly = false) {
  const root = join(await mkdtemp(join(tmpdir(),"store-bridge-")),"petstar-store-v1");
  for (const name of ["","data","wishes"]) await mkdir(join(root,name),{mode:0o700});
  const store = await openPrivateStore(join(root,"data")), queue = await inbox(join(root,"wishes"));
  const server = service(store,catalogOnly ? null : queue);
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>server.close());
  const base = "http://127.0.0.1:"+server.address().port;
  const request = url => fetch(base + url);
  const poll = async () => ({health:await request("/health").then(r=>r.ok?r.json():null),pending:await queue.pending()});
  const push = p => store.receive(p.doc,p.key,p.image,p.at);
  const ack = async (id,hash) => { await queue.ack(id,hash); return {id}; };
  return {root,base,request,cloud:{poll,push,ack}};
}
test("备案常驻模式只传商品，禁用心愿且不投递队列",async t=>{
  const {base,cloud} = await setup(t,true);
  const body = {id:"wish-"+"3".repeat(32),text:"小包装"};
  const response = await fetch(base+"/api/wishes",{method:"POST",headers:{
    "Content-Type":"application/json","X-Petstar-Wish":"mini"},body:JSON.stringify(body)});
  assert.equal(response.status,405);
  assert.deepEqual((await cloud.poll()).pending,[]);
  let attempted = false;
  const result = await tick({catalogOnly:true,now:at,daily:async()=>({day,status:"checked"}),
    local:async()=>({day,at,cards:1,packet:async()=>packet(8)}),
    cloud:{...cloud,poll:async()=>({health:(await cloud.poll()).health,pending:[{...body,at:Date.now()}]})},
    deliver:async()=>{attempted=true;}});
  assert.deepEqual(result.issues,[]);
  assert.equal(result.cards,1);
  assert.equal(attempted,false);
});
test("同日新版、热切换、旧版本和损坏图片保护、健康与提醒去重",async t=>{
  const {cloud,request} = await setup(t);
  let next = packet(8);
  const opts = { cloud,local:async()=>({day,at:next.at,cards:1,packet:async()=>next}),
    now:at+10000,daily:async()=>({day,status:"checked"}) };
  const first = await tick(opts);
  assert.deepEqual(first.issues,[]);
  const url = "/media/thumb/"+id+"?v="+first.key.slice(0,16);
  assert.equal((await request(url)).status,200);
  next = packet(9,at+1);
  const passed = await tick({...opts,previous:first});
  assert.deepEqual(passed.issues,[]);
  assert.equal((await request(url)).status,404);
  assert.equal((await cloud.push(next)).sent,0);
  await assert.rejects(cloud.push(packet(8)));
  await assert.rejects(cloud.push(packet(12,at+1)));
  next = packet(10,at+2,Buffer.from("broken"));
  const failure = await tick({...opts,previous:passed});
  assert.ok(failure.issues.length);
  assert.equal((await (await request("/api/product/"+id)).json()).originalPrice,9);
  const messages = [], send = async text=>messages.push(text);
  const alert = await notice(failure,{},send);
  await notice(failure,{alert},send);
  await notice(passed,{alert},send);
  assert.equal(messages.length,2);
  assert.equal((await request("/api/catalog?offset=0&offset=3")).status,400);
});
test("当天手动核准且私有桥健康才解除旧告警，恢复只送一次",async ()=>{
  const stamp = Date.parse(day+"T18:27:00+08:00");
  const key = sha("manual");
  const health = {source:"store-v1",batch:day,updatedAt:stamp,cards:1,revision:key.slice(0,16)};
  const local = async()=>({manual:true,day,at:stamp,cards:1});
  const previous = {key,alert:"old"};
  const opts = {now:stamp+1000,previous,local,catalogOnly:true,cloud:{poll:async()=>({health})},
    daily:async()=>({day,status:"failed",recordedAt:stamp-1000})};
  const result = await tick(opts);
  assert.deepEqual(result.issues,[]);
  const sent = [];
  const recovered = await recordNotice(result,previous,async text=>sent.push(text));
  await recordNotice(result,recovered,async text=>sent.push(text));
  assert.equal(sent.length,1);
  assert.match(sent[0],/手动.*恢复/);
  assert.deepEqual((await tick({...opts,daily:async()=>null})).issues,[]);
  for (const change of [
    {daily:async()=>({day,status:"failed",recordedAt:stamp+1})},
    {daily:async()=>({day,status:"unreadable"})},
    {local:async()=>({...await local(),manual:false})},
    {cloud:{poll:async()=>({health:{...health,fallback:true}})}},
    {now:stamp+24*3600000,daily:async()=>null}
  ]) assert.ok((await tick({...opts,...change})).issues.includes("凌晨同步未通过或缺少回执"));
});
test("已有失败回执立即提醒，尚未生成仅在北京时间四点起提醒，断连或通知失败不得报正常",async ()=>{
  const before = Date.parse("2026-12-14T03:15:00+08:00");
  const key = sha("batch");
  const health = {source:"store-v1",batch:day,updatedAt:before,cards:1,revision:key.slice(0,16)};
  const opts = {now:before,previous:{key},cloud:{poll:async()=>({health,pending:[]})},
    local:async()=>({day,at:before,cards:1}),daily:async()=>null};
  assert.deepEqual((await tick(opts)).issues,[]);
  for (const status of ["failed","review"]) {
    const result = await tick({...opts,daily:async()=>({day,status})});
    assert.deepEqual(result.issues,["凌晨同步未通过或缺少回执"]);
  }
  const late = await tick({...opts,now:before+45*60000});
  assert.equal(late.issues.length,1);
  const down = await tick({...opts,cloud:{poll:async()=>{throw Error("offline")}}});
  assert.deepEqual(down.issues,["腾讯云连接未确认"]);
  await assert.rejects(notice(down,{},async()=>{throw Error("未送达")}),/未送达/);
});
test("心愿先排队、重试不重复通知、跨进程保留、回执后不存原文",async t=>{
  const {root,base,cloud,request} = await setup(t);
  const message = {id:"wish-"+"1".repeat(32),text:"想要无香猫砂"};
  const submit = data=>fetch(base+"/api/wishes",{method:"POST",headers:{
    "Content-Type":"application/json","X-Petstar-Wish":"mini"},body:JSON.stringify(data)});
  assert.equal((await submit({...message,text:"  "})).status,422);
  assert.equal((await submit({...message,text:"15500001111"})).status,422);
  assert.equal((await submit(message)).status,202);
  assert.equal((await submit(message)).status,202);
  assert.equal((await request("/api/wishes")).status,503);
  const list = await (await inbox(join(root,"wishes"))).pending();
  assert.equal(list.length,1);
  let sends=0,tries=0;
  const deliver = entry=>deliverOnce(entry,root,async action=>{
    if (action === "-Append") return {status:"待发送"};
    if (++tries===1) throw Error("回写失败");
    return {status:"已发送"};
  },async()=>{sends++});
  const opts = {cloud,deliver,now:at,local:async()=>{throw Error()},daily:async()=>null};
  await tick(opts);
  assert.equal((await cloud.poll()).pending.length,1);
  await tick(opts);
  assert.equal(sends,1);
  assert.equal((await cloud.poll()).pending.length,0);
  assert.equal((await submit(message)).status,200);
  assert.equal((await submit({...message,text:"换内容"})).status,503);
  assert.ok(!(await readFile(join(root,"wishes",message.id+".json"),"utf8")).includes(message.text));
});

test("五页心愿候选：断网重试沿用编号，核对双送回执，扫码参数不能改写目标",async t=>{
  const {root,base,cloud}=await setup(t);
  const cfg={appid:"wx"+"c".repeat(16),env:"xingban-pet-"+"b".repeat(17)};
  const origin="https://store.example.invalid";
  for(const bad of [undefined,"http://store.example.invalid",origin+"/path",origin+"?q=1",origin+"@other.invalid"])
    await assert.rejects(wishCandidate(cfg,bad), /HTTPS/);
  const files=await wishCandidate(cfg,origin);
  const requests=[];
  let responseOverride;
  const wx={showToast(){}, async request(opts){
    requests.push(opts);
    try {
      const r=await fetch(base+"/api/wishes",{method:opts.method,headers:opts.header,body:JSON.stringify(opts.data)});
      const data=await r.json();
      if(requests.length===1) return opts.fail(Error("回执丢失"));
      opts.success(responseOverride || {statusCode:r.status,data});
    } catch(err) { opts.fail(err); }
  }};
  const mod={exports:{}};
  new Function("module","wx",files.get("mini/source.js"))(mod,wx);
  const source=mod.exports.selectSource({origin:"https://other.invalid"});
  let page;
  const require=createRequire(new URL("../miniprogram/pages/wish.js",import.meta.url));
  new Function("require","wx","getApp","Page",files.get("mini/pages/wish.js"))(
    require,wx,()=>({source}),p=>{page={...p,setData(values){Object.assign(this.data,values)}};});
  page.edit({detail:{value:"test@example.invalid"}});
  await page.save();
  assert.equal(requests.length,0);
  const text="希望补货小包装无香猫砂";
  page.edit({detail:{value:text}});
  await Promise.all([page.save(),page.save()]);
  assert.equal(requests.length,1);
  assert.equal(page.data.wish,text);
  const entry=requests[0].data;
  assert.deepEqual(Object.keys(entry).sort(),["id","text"]);
  assert.equal(entry.text,text);
  responseOverride={statusCode:200,data:{...entry,queued:true,saved:true,notified:true}};
  await page.save();
  assert.equal(page.data.wish,text);
  responseOverride=null;
  await page.save();
  assert.match(page.data.hint,/正在转交/);
  assert.equal(page.data.wish,"");
  const {pending}=await cloud.poll();
  assert.equal(pending.length,1);
  assert.equal(pending[0].id,entry.id);
  let writes=0, notices=0;
  const deliver=row=>deliverOnce(row,root,async action=>{
    if(action==="-Append"){writes++;return {status:"待发送"};}
    return {status:"已发送"};
  },async()=>{notices++;});
  const options={cloud,deliver,now:at,local:async()=>{throw Error()},daily:async()=>null};
  await tick(options);
  const result=await source.submitWish(entry);
  assert.deepEqual(result,{id:entry.id,queued:false,saved:true,notified:true});
  await tick(options);
  assert.deepEqual([writes,notices],[1,1]);
  for(const req of requests){
    assert.equal(req.url,origin+"/api/wishes");
    assert.equal(req.data.id,entry.id);
  }
});

test("手机接口构建：读取版本化图片、更新时分与心愿入队，不把排队当私信成功",async t=>{
  const {base,cloud}=await setup(t);
  await cloud.push(packet(8));
  const origin="https://store.example.invalid";
  const file=new URL("../miniprogram/source.js",import.meta.url);
  const input=await readFile(file,"utf8");
  assert.throws(()=>storeSource(input,"http://localhost"));
  const mod={exports:{}};
  const adapter={
    async request(opts) {
      assert.equal(new URL(opts.url).origin,origin);
      const result=await fetch(opts.url.replace(origin,base),{
        method:opts.method, headers:opts.header, body:JSON.stringify(opts.data)
      });
      opts.success({statusCode:result.status,data:await result.json()});
    },
    async downloadFile(opts) {
      assert.equal(new URL(opts.url).origin,origin);
      const result=await fetch(opts.url.replace(origin,base));
      opts.success({statusCode:result.status,tempFilePath:"wxfile://tmp/sample"});
    }
  };
  new Function("module","require","wx",storeSource(input,origin))(mod,createRequire(file),adapter);
  const source=mod.exports.selectSource({local:"1"});
  const page=await source.list({q:"猫粮"});
  assert.equal(page.batch,"2026-12-14 13:00");
  const detail=await source.detail(page.items[0].id);
  assert.equal(detail.originalPrice,8);
  for(const url of [detail.thumb,...detail.gallery]) assert.equal(await mod.exports.photo(url),"wxfile://tmp/sample");
  const entry={id:"wish-"+"2".repeat(32),text:"希望有更小包装"};
  assert.deepEqual(await source.submitWish(entry),{id:entry.id,queued:true,saved:false,notified:false});
  assert.equal((await cloud.poll()).pending.length,1);
  await assert.rejects(source.submitWish({...entry,text:""}));
});
