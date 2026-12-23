import test from "node:test";
import assert from "node:assert/strict";
import {run} from "./checkout_p5_payment_trial.cjs";
import {paymentRehearsal} from "./checkout_p5_payment.mjs";

function fixture() {
  const cfg={batch:"a".repeat(32),start:1800000000000};
  let time=cfg.start,reads=0,lose=false;
  const row={_id:cfg.batch,start:cfg.start,rev:0,leaseUntil:0,payload:'{"done":[],"workers":[]}'};
  const getCollection=name=>{
    assert.equal(name,"checkout_p5_trial02");
    return {where:filter=>({
      async get(){
        assert.deepEqual(filter,{_id:cfg.batch});
        reads++;
        return {data:[structuredClone(row)]};
      },
      async update({data}){
        assert.deepEqual(Object.keys(filter).sort(),["_id","leaseUntil","rev","start"]);
        if(Object.entries(filter).some(([key,value])=>row[key]!==value))return {stats:{updated:0}};
        Object.assign(row,data);
        if(lose&&data.payload)throw Error("lost ack");
        return {stats:{updated:1}};
      }
    })};
  };
  const call=(op,extra={},impl=paymentRehearsal)=>run(cfg,{batch:cfg.batch,op,...extra},getCollection,impl,()=>time);
  return {call,row,reads:()=>reads,lose:v=>lose=v,tick:n=>time+=n};
}

test("第二批只处理固定模拟步骤，错批、额外字段、过期和越序拒绝",async()=>{
  const m=fixture();
  for(const event of [{amount:1},{batch:"wrong"},{op:"pay"},{openid:"buyer"},{query:{}}])
    assert.deepEqual(await m.call("prepare",event),{denied:true});
  assert.equal(m.reads(),0);
  assert.deepEqual(await m.call("submit"),{denied:true});
  assert.deepEqual(await m.call("audit"),{denied:true});
  m.tick(7200000);
  assert.deepEqual(await m.call("prepare"),{denied:true});
  assert.equal(m.reads(),2);
  assert.equal(m.row.rev,0);
});

test("并发先占用后模拟，回执丢失和两次断网后从云记录重载，只有一个到账结果",async()=>{
  const m=fixture();
  m.lose(true);
  await assert.rejects(m.call("prepare"),/lost ack/);
  m.lose(false);
  assert.equal((await m.call("prepare")).replay,true);
  let prepayCalls=0;
  function instrument(options){
    return paymentRehearsal({...options,exchange:(kind,data)=>{
      if(kind==="prepay")prepayCalls++;
      return options.exchange(kind,data);
    }});
  }
  for(const op of ["interrupt","submit","offline","resume","notice","lost","recover","duplicate"]){
    const replies=await Promise.all([m.call(op,{},instrument),m.call(op,{},instrument)]);
    assert.equal(replies.filter(r=>r.busy).length,1);
    assert.equal(replies.filter(r=>r.simulated).length,1);
    assert.equal((await m.call(op)).replay,true);
    assert.doesNotMatch(m.row.payload,/fictional_session|prepay_id|paySign|apiV3Key|privateKey|ciphertext/);
  }
  assert.equal(prepayCalls,2); // only retry after a verified NOTPAY
  assert.deepEqual(await m.call("audit"),{simulated:true,orders:1,paid:1,redeemed:1,due:8800,workers:1,rev:9});
  assert.equal(m.row.leaseUntil,0);
});

test("模拟进程异常后等待占用到期才能接管，过期运行不能写回",async()=>{
  const m=fixture();
  await assert.rejects(m.call("prepare",{},()=>{throw Error("restart")}),/restart/);
  assert.deepEqual(await m.call("prepare"),{busy:true});
  m.tick(30000);
  assert.equal((await m.call("prepare")).rev,1);
  const reserved=JSON.parse(m.row.payload).snapshot.book.drafts[0][1].merchantRef;
  let interruptedId;
  const result=await m.call("interrupt",{},options=>{
    m.tick(31000);
    return paymentRehearsal({...options,exchange:(kind,body)=>{
      interruptedId=body.out_trade_no;
      return options.exchange(kind,body);
    }});
  });
  assert.deepEqual(result,{denied:true});
  assert.equal(m.row.rev,1);
  assert.equal((await m.call("interrupt")).rev,2);
  assert.equal(interruptedId,reserved);
  assert.equal(JSON.parse(m.row.payload).id,reserved);
});
