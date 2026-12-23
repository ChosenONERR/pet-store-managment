import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {run} from "./checkout_p5_identity.cjs";
import {page} from "./checkout_p5_identity_phone.mjs";

const hash=text=>createHash("sha256").update(text).digest("hex");
const p={env:"test",appid:"app",owner:hash("app:test:buyer"),batch:"b".repeat(32),
  start:1800000000000,role:"order"};
function setup(policy={}){
  let now=p.start;
  const row={_id:p.batch,start:p.start,rev:0,phase:0};
  const col={where(filter){
    const ok=()=>Object.keys(filter).every(k=>row[k]===filter[k]);
    return {get:async()=>({data:ok()?[structuredClone(row)]:[]}),
      update:async({data})=>{
        if(!ok()||(mode.block!=null&&data.phase===mode.block))return {stats:{updated:0}};
        Object.assign(row,data);
        return {stats:{updated:1}};
      }};
  }};
  const mode={},requests=[];
  const cloud={database:()=>({collection:name=>{
    assert.equal(name,"checkout_p5_identity04");
    return col;
  }}),callFunction:async({name,data})=>{
    assert.equal(name,"checkoutP5IdentityPay04");
    requests.push(data);
    const result=await backend({...data,tcbContext:{}});
    if(mode.drop===data.op)throw Error("lost");
    if(mode.corrupt && result.result)result.result.amount.total--;
    return {result};
  }};
  const backend=data=>run({role:"pay",batch:p.batch,start:p.start},data,cloud,{},()=>now);
  const send=(op,extra={},who="buyer",actual=who)=>run({...p,...policy},{op,batch:p.batch,...extra},
    {...cloud,getWXContext:()=>({APPID:p.appid,OPENID:who,ENV:p.env})},
    {environment:{WX_OPENID:actual,WX_APPID:p.appid}},()=>now);
  return {send,backend,requests,row,mode,tick:ms=>now+=ms};
}
test("只认本次登记的微信；预览不建单，非本人和额外金额均被拒绝",async()=>{
  const {send,row}=setup();
  assert.deepEqual(await send("status"),{state:"ready"});
  for(const bad of [send("pay",{},"other"),send("pay",{},"buyer","other"),
     send("pay",{amount:1}),send("pay",{dropReceipt:false}),send("pay",{dropped:true}),
     send("pay",{batch:"x"}),send("confirm")])
    assert.deepEqual(await bad,{denied:true});
  assert.equal(row.rev,0);
});
test("平台附加字段不影响按钮，事件中的身份不能替代本次微信上下文",async()=>{
  const {send,row}=setup();
  const extra={userInfo:{openId:"buyer"},tcbContext:{},requestId:"test"};
  assert.deepEqual(await send("status",extra),{state:"ready"});
  assert.deepEqual(await send("status",extra,"other"),{denied:true});
  assert.deepEqual(await send("pay",{...extra,buyer:"buyer"}),{denied:true});
  assert.deepEqual(await send("pay",{...extra,amount:8800}),{denied:true});
  assert.equal(row.rev,0);
});
test("模拟交易后另行查单；新实例回读同一凭据，重放不再核销",async()=>{
  const {send,backend,requests,row}=setup();
  assert.deepEqual(await send("pay"),{state:"confirming"});
  assert.deepEqual(JSON.parse(row.book).transactions,[]);
  assert.deepEqual(await backend(requests[0]),{denied:true});
  assert.deepEqual(await send("status",{},"other"),{denied:true});
  const receipt={state:"confirmed",simulation:true,amount:8800,at:p.start};
  assert.deepEqual(await send("status"),receipt);
  assert.deepEqual(await send("pay"),receipt);
  assert.deepEqual(await send("status"),receipt);
  assert.deepEqual(requests.map(r=>r.op),["simulate","query"]);
  assert.equal(JSON.parse(row.book).transactions.length,1);
  assert.deepEqual(JSON.parse(row.book).occupied,[["trial",row.id]]);
  assert(!JSON.stringify([row,requests]).includes('"buyer":"buyer"'));
  assert(!JSON.stringify(row).includes(p.owner));
  assert(!JSON.stringify(row).includes(requests[0].nonce));
});
test("丢回执、查单错额和保存失败都不误报到账，原单可恢复",async()=>{
  const {mode,send,row}=setup();
  mode.drop="simulate";
  assert.deepEqual(await send("pay"),{retry:true});
  const original=row.result;
  mode.corrupt=true;
  assert.deepEqual(await send("status"),{retry:true});
  mode.corrupt=false;
  mode.block=3;
  assert.deepEqual(await send("status"),{retry:true});
  assert.equal(row.phase,2);
  delete mode.block;
  assert.equal((await send("status")).state,"confirmed");
  assert.equal(row.result,original);
  row.result="{}";
  assert.deepEqual(await send("status"),{retry:true});
});
test("独立手机页：打开先读，模拟只点一次，重新读取不重付",async t=>{
  const {send,requests}=setup(),ops=[];
  const client=page({order:"mock",batch:p.batch,until:"test"});
  client.setData=patch=>Object.assign(client.data,patch);
  globalThis.wx={cloud:{callFunction:async({name,data})=>{
    assert.equal(name,"mock");
    assert.equal(data.batch,p.batch);
    ops.push(data.op);
    return {result:await send(data.op)};
  }}};
  t.after(()=>{delete globalThis.wx;});
  await client.check();
  assert.equal(client.data.op,"pay");
  await Promise.all([client.check(),client.check()]);
  assert.equal(client.data.title,"模拟到账已确认");
  await client.check();
  assert.deepEqual(ops,["status","pay","status","status"]);
  assert.equal(requests.length,2);
});

test("模拟付款端已保存、订单端超时：仅补查原单，查单再失败也不重付",async t=>{
  t.mock.method(globalThis,"setTimeout",fn=>queueMicrotask(fn));
  for(const offline of [false,true]){
    const {send,requests,row}=setup(),ops=[];
    const client=page({order:"mock",batch:p.batch,until:"test"});
    client.setData=patch=>Object.assign(client.data,patch);
    t.after(()=>{delete globalThis.wx;});
    globalThis.wx={cloud:{callFunction:async({data})=>{
      ops.push(data.op);
      if(offline&&ops.length>2)throw {errCode:-1};
      const result=await send(data.op);
      if(data.op==="pay")throw {errCode:-1};
      return {result};
    }}};
    await client.check();
    await Promise.all([client.check(),client.check()]);
    assert.deepEqual(ops,["status","pay",...Array(offline?4:1).fill("status")]);
    assert.equal(client.data.op,"status");
    assert.equal(client.data.title,offline?"暂时无法确认":"模拟到账已确认");
    assert.equal(row.phase,offline?2:3);
    assert.equal(requests.filter(x=>x.op==="simulate").length,1);
  }
});
test("首次补查也超时、云端尚在写入，仍能自动取得原单凭据",async t=>{
  const {send,row,requests}=setup(),ops=[],delays=[];
  t.mock.method(globalThis,"setTimeout",(fn,ms)=>{delays.push(ms);queueMicrotask(fn);});
  const client=page({order:"mock",batch:p.batch,until:"test"});
  client.setData=patch=>Object.assign(client.data,patch);
  t.after(()=>{delete globalThis.wx;});
  globalThis.wx={cloud:{callFunction:async({data})=>{
    ops.push(data.op);
    if(ops.length===3)throw {errCode:-1};
    if(ops.length===4)return {result:{retry:true}};
    const result=await send(data.op);
    if(data.op==="pay")throw {errCode:-1};
    return {result};
  }}};
  await client.check();
  await client.check();
  assert.deepEqual(ops,["status","pay","status","status","status"]);
  assert.deepEqual(delays,[1500,3000,5000]);
  assert.equal(client.data.title,"模拟到账已确认");
  assert.equal(row.phase,3);
  assert.deepEqual(requests.map(r=>r.op),["simulate","query"]);
});
test("补查等待期间离开页面或到达批次截止时间，停止云端调用",async t=>{
  let resume,calls=0;
  t.mock.method(globalThis,"setTimeout",fn=>{resume=fn;});
  t.after(()=>{delete globalThis.wx;});
  globalThis.wx={cloud:{callFunction:async()=>{calls++;return {result:{retry:true}};}}};
  for(const leave of [true,false]){
    const config={end:Date.now()+10000};
    const client=page(config);
    client.setData=patch=>Object.assign(client.data,patch);
    const pending=client.check();
    await new Promise(resolve=>setImmediate(resolve));
    if(leave)client.onUnload();
    else config.end=Date.now();
    resume();
    await pending;
    if(!leave)assert.equal(client.data.title,"验收已到期");
  }
  assert.equal(calls,2);
});
test("付款请求仍在有效期内，查单不重新给出付款入口",async()=>{
  const {send,mode,row,tick}=setup();
  mode.block=2;
  assert.deepEqual(await send("pay"),{retry:true});
  assert.equal(row.phase,1);
  assert.deepEqual(await send("status"),{retry:true});
  tick(15001);
  assert.deepEqual(await send("status"),{state:"reserved"});
});
test("04 批：云端扣留已保存的付款回执，手机自动补查原单，回读不重复核销",async t=>{
  const {send,row,requests}=setup({dropReceipt:true}),ops=[],delays=[];
  t.mock.method(globalThis,"setTimeout",(fn,ms)=>{delays.push(ms);queueMicrotask(fn);});
  const client=page({order:"mock",batch:p.batch,until:"test"});
  client.setData=patch=>Object.assign(client.data,patch);
  t.after(()=>{delete globalThis.wx;});
  const responses=[];
  globalThis.wx={cloud:{callFunction:async({data})=>{
    ops.push(data.op);
    const result=await send(data.op);
    responses.push({result,phase:row.phase,dropped:row.dropped});
    return {result};
  }}};
  await client.check();
  await Promise.all([client.check(),client.check()]);
  assert.deepEqual(responses[1],{result:{retry:true},phase:2,dropped:true});
  assert.deepEqual(delays,[1500]);
  assert.equal(client.data.title,"模拟到账已确认");
  await client.check();
  assert.deepEqual(responses[2],responses[3]);
  assert.deepEqual(ops,["status","pay","status","status"]);
  assert.deepEqual(requests.map(r=>r.op),["simulate","query"]);
  assert.equal(JSON.parse(row.book).transactions.length,1);
  assert.deepEqual(JSON.parse(row.book).occupied,[["trial",row.id]]);
});
test("同单并发只模拟一次；过期拒绝两个入口",async()=>{
  const {send,backend,requests,tick}=setup();
  await Promise.all([send("pay"),send("pay")]);
  assert.equal(requests.filter(x=>x.op==="simulate").length,1);
  tick(7200000);
  assert.equal((await send("status")).state,"expired");
  assert.equal((await backend(requests[0])).state,"expired");
});

