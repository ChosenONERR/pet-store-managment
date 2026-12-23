import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {run} from "./checkout_p5_connector_trial.cjs";

const hash=s=>createHash("sha256").update(s).digest("hex");
function setup(t){
  let now=1800000000000;
  t.mock.method(Date,"now",()=>now);
  const owner=hash("app:env:owner_wx"),batch="b".repeat(32),buyer=hash(batch+":"+owner);
  const p={start:now,batch,buyer,appid:"app"};
  const row={_id:batch,batch,openid:buyer,appid:"app",mchid:"fake-shop",out_trade_no:batch,
    status:"pending",rev:0,until:now+7200000,due:1,currency:"CNY"};
  const wire={_id:"wire"+batch,batch,phase:0,seq:0};
  const calls=[],options={};
  const cloud={getWXContext:()=>({}),database:()=>({collection:name=>{
    assert.equal(name,"checkout_p5_connector06");
    return {where:f=>{
      const find=()=>[row,wire].find(r=>Object.entries(f).every(([k,v])=>r[k]===v));
      return {get:async()=>({data:structuredClone([find()].filter(Boolean))}),update:async({data})=>{
        const r=find();if(r)Object.assign(r,data);return {stats:{updated:r?1:0}};
      }};
    }};
  }}),callFunction:async({name,data})=>{
    assert.equal(name,"checkoutP5ConnectorMock06");
    calls.push(data);
    const result=await mock(data);
    if(data.step===options.corrupt)result.result.amount.total=2;
    return {result};
  }};
  const mock=data=>run({...p,role:"mock"},data,{},cloud);
  const phone=(op,user="owner_wx",extra={})=>run({...p,owner,env:"env",role:"order"},{batch,op,...extra},
    {environment:{WX_APPID:"app",WX_OPENID:user}},
    {...cloud,getWXContext:()=>({OPENID:user,APPID:"app",ENV:"env"})});
  const tick=(name="tick")=>run({...p,role:"pay",names:["tick"]},{Type:"Timer",TriggerName:name},{},cloud);
  return {phone,tick,mock,calls,options,row,wire,advance:(ms=60001)=>now+=ms};
}

test("06 登记店主启动一次，独立模拟通道丢回执，定时原单查回退款",async t=>{
  const {phone,tick,mock,calls,row,wire,advance}=setup(t);
  assert((await phone("start","other")).denied);
  assert((await phone("start","owner_wx",{amount:1})).denied);
  assert((await tick("other")).denied);
  assert((await mock({})).denied);
  assert.equal((await phone("status")).state,"ready");
  await Promise.all([phone("start"),phone("start")]);
  assert.equal((await phone("status")).state,"payment");
  assert.equal(wire.phase,1);
  assert((await mock(calls[0])).denied);
  advance();
  await Promise.all([tick(),tick()]);
  assert.equal((await phone("start")).state,"refund");
  assert.equal(wire.phase,2);
  advance();
  assert.equal((await tick()).state,"done");
  assert.equal((await phone("status")).state,"done");
  assert.deepEqual(calls.map(c=>c.step),[0,1,2,3]);
  assert.equal(row.refund.status,"refunded");
  assert(!JSON.stringify({calls,row,wire}).includes("owner_wx"));
  advance(7200000);
  for(const result of await Promise.all([tick(),phone("start"),mock(calls[0])]))assert.equal(result.state,"expired");
});
test("06 响应与独立记录冲突不入账，恢复后仅查原单；停止新演练",async t=>{
  const {phone,tick,row,advance,options,calls}=setup(t);
  await phone("start");
  options.corrupt=1;
  advance();
  await tick();
  assert.equal(row.status,"pending");
  options.corrupt=null;
  advance();
  await tick();
  assert.equal(row.status,"paid");
  assert.deepEqual(calls.map(c=>c.step),[0,1,1,2]);
  advance(6900000);
  assert.equal((await phone("start")).state,"late");
});
