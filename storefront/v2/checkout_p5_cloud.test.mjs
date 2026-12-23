import assert from "node:assert/strict";
import test from "node:test";
import {run} from "./checkout_p5_cloud.cjs";
import {orderRehearsal} from "./checkout_p5_orders.mjs";

function mock() {
  const cfg = {batch:"a".repeat(32),start:1000};
  let time = cfg.start, reads=0, conflicts=0, fail=false, expire=false;
  const row = {_id:cfg.batch,start:cfg.start,rev:0,payload:JSON.stringify({done:[]})};
  const collection = name => {
    assert.equal(name,"checkout_p5_trial01");
    return {where:filter=>({
      async get() {
        reads++;
        assert.deepEqual(filter,{_id:cfg.batch});
        if (expire) time+=7200000;
        return {data:[structuredClone(row)]};
      },
      async update({data}) {
        assert.equal(filter.start,row.start);
        assert.equal(filter._id,row._id);
        if (filter.rev!==row.rev) {
          conflicts++;
          return {stats:{updated:0}};
        }
        Object.assign(row,data);
        if (fail) throw Error("response lost");
        return {stats:{updated:1}};
      }
    })};
  };
  const call=(op,patch={})=>run(cfg,{batch:cfg.batch,op,...patch},collection,orderRehearsal,()=>time);
  return {row,call,counts:()=>({reads,conflicts}),lose:value=>fail=value,
    tick:n=>time+=n,expireOnRead:()=>expire=true};
}

test("错批、额外参数、未到开始、两小时截止、读时到期都拒绝，客户端不能提交结果",async()=>{
  const m = mock();
  for(const patch of [{batch:"x"},{op:"pay"},{amount:1},{openid:"buyer"},{query:{trade_state:"SUCCESS"}}])
    assert.deepEqual(await m.call("prepare",patch),{denied:true});
  m.tick(-1);
  assert.deepEqual(await m.call("prepare"),{denied:true});
  m.tick(7200001);
  assert.deepEqual(await m.call("prepare"),{denied:true});
  assert.equal(m.counts().reads,0);
  const other=mock();
  other.expireOnRead();
  assert.deepEqual(await other.call("prepare"),{denied:true});
  assert.equal(other.row.rev,0);
});

test("分次重载、提交后断线和三个并发冲突，不重复建单、用券或入账",async()=>{
  const m = mock();
  assert.deepEqual(await m.call("paidA"),{denied:true});
  await m.call("prepare");
  m.lose(true);
  await assert.rejects(m.call("submitA"),/response lost/);
  m.lose(false);
  assert.equal((await m.call("submitA")).replay,true);
  await m.call("submitB");
  await m.call("cancel");
  await m.call("close");
  await Promise.all([m.call("right"),m.call("left")]);
  await Promise.all([m.call("paidB"),m.call("paidA")]);
  await Promise.all([m.call("conflict"),m.call("conflict")]);
  assert.equal(m.counts().conflicts,3);
  assert.deepEqual(await m.call("audit"),{simulated:true,closed:1,paid:1,review:1,redeemed:1,due:8800,rev:10});
  m.tick(7200000);
  assert.deepEqual(await m.call("audit"),{denied:true});
});

test("同时提交两个页面只持久化一个订单，旧版本不覆盖，异常数据不继续",async()=>{
  const m=mock();
  await m.call("prepare");
  await Promise.all([m.call("submitA"),m.call("submitB")]);
  assert.equal(m.counts().conflicts,1);
  assert.equal(JSON.parse(m.row.payload).book.orders.length,1);
  m.row.rev++;
  assert.deepEqual(await m.call("cancel"),{denied:true});
});
