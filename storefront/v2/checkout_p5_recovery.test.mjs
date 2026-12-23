import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {run} from "./checkout_p5_recovery.cjs";
test("05 店主启动一次，后台补查付款和退款，跨实例重放与过期",async t=>{
  let now=1800000000000;
  t.mock.method(Date,"now",()=>now);
  const batch="a".repeat(32),buyer="trial";
  const p={start:now,batch,buyer,appid:"app",env:"env",role:"order",
    owner:createHash("sha256").update("app:env:me").digest("hex")};
  const row={_id:batch,batch,openid:buyer,appid:"fake-app",mchid:"fake-shop",out_trade_no:batch,
    status:"pending",rev:0,until:now+7200000,due:1,currency:"CNY"};
  const wire={_id:"wire"+batch,batch,phase:0};
  const cloud={database:()=>({collection:()=>({where:f=>{
    const find=()=>[row,wire].find(r=>Object.entries(f).every(([k,v])=>r[k]===v));
    return {get:async()=>({data:structuredClone([find()].filter(Boolean))}),update:async({data})=>{
      const r=find();if(r)Object.assign(r,data);return {stats:{updated:r?1:0}};
    }};
  }})}),getWXContext:()=>({})};
  const phone=(op,user="me")=>run(p,{batch,op},{environment:{WX_APPID:"app",WX_OPENID:user}},
    {...cloud,getWXContext:()=>({OPENID:user,APPID:"app",ENV:"env"})});
  const tick=()=>run({...p,role:"pay",names:["tick"]},{Type:"Timer",TriggerName:"tick"},{},cloud);
  assert((await phone("start","other")).denied);
  assert.equal((await phone("start")).state,"payment");
  assert.equal(wire.phase,1);
  now+=60000;
  await Promise.all([tick(),tick()]);
  assert.equal((await phone("start")).state,"refund");
  assert.equal(wire.phase,2);
  now+=60001;
  assert.equal((await tick()).state,"done");
  assert.equal((await phone("status")).state,"done");
  now=p.start+7200000;
  assert.equal((await tick()).state,"expired");
});
