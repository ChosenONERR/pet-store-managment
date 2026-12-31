import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import persistence from './guest_entry_trial/persist.js';
import policy from './guest_entry_policy.js';
import notice from './guest_entry_notice.js';

function setup() {
  let time = 1800000000000;
  const hash = v => createHash('sha256').update(v).digest('hex');
  const testerBatch = 'a'.repeat(32);
  const config = { env:'test', appid:'demo', owner:hash('demo:test:owner'), testerBatch,
    testers:[hash(testerBatch + hash('demo:test:visitor'))] };
  const options = { ...policy, ...notice, now: () => time, config };
  const store = { row:persistence.initialRow(options), reads:0, writes:0 };
  function collection(name) {
    assert.equal(name, 'guest_trial_state_v1');
    return { where(query) {
      assert.equal(query._id, 'rehearsal_v1');
      return {
        async get() {
          store.reads++;
          if (store.offline) throw Error();
          return { data: store.row ? [structuredClone(store.row)] : [] };
        },
        async update({data}) {
          store.writes++;
          if (store.fail) throw Error();
          if (store.conflict || store.row.rev !== query.rev) return {stats:{updated:0}};
          store.row = {...store.row, ...data};
          return {stats:{updated:1}};
        }
      };
    } };
  }
  // No shared service or SDK instance, even between begin and observe.
  function call(user, action, data={}) {
    const cloud = { database:()=>({collection}), getWXContext:()=>({ APPID:'demo', ENV:'test', OPENID:user }) };
    return persistence.createPersistentTrial({...options,cloud})({action,...data},
      {environment:{WX_OPENID:user,WX_APPID:'demo'}});
  }
  const guest = (action,data) => call('visitor',action,data);
  const board = () => call('owner','dashboard');
  async function admin(action,b) {
    const {version,members} = b || await board();
    return call('owner',action,{version,id:'g1',request:members[0]?.request});
  }
  const tick = ms => {time+=ms;};
  async function scan() {
    const {ticket} = await guest('begin');
    tick(8000);
    return guest('observe',{ticket,observed:true});
  }
  async function apply() {
    assert.equal((await admin('resume')).paused,false);
    const {ticket,stage} = await scan();
    assert.equal(stage,'contact');
    assert.equal((await guest('request',{ticket})).stage,'waiting');
    return {ticket};
  }
  return { call, guest, board, admin, scan, apply, tick, store, config };
}

test('冷启动恢复待审批，查询不重复写，批准不刷新蓝牙时限', async () => {
  const s=setup();
  assert.equal((await s.board()).paused,true);
  const visit=await s.apply();
  const writes=s.store.writes;
  s.tick(30000);
  const b=await s.board();
  assert.equal(b.members[0].seconds,270);
  assert.equal((await s.guest('mine')).ticket,visit.ticket);
  assert.equal(s.store.writes,writes);
  for (const value of ['visitor','OPENID',s.config.owner,s.config.testers[0],s.config.testerBatch,visit.ticket])
    assert.ok(!s.store.row.payload.includes(value));
  assert.equal((await s.admin('approve',b)).members[0].state,'granted');
  assert.equal((await s.guest('mine',visit)).stage,'recheck');
  assert.notEqual((await s.guest('simulate',visit)).stage,'done');
  assert.equal((await s.scan()).stage,'ready');
  assert.equal((await s.board()).notices.length,3);
});

test('跨实例：申请到期、拒绝、撤销、黑名单与停用', async () => {
  const s=setup();
  await s.apply();
  const pending=await s.board();
  s.tick(300000);
  assert.equal((await s.admin('approve',pending)).stage,'stale');
  assert.equal((await s.board()).members[0].waiting,false);
  const {ticket}=await s.scan();
  await s.guest('request',{ticket});
  assert.equal((await s.admin('approve',pending)).stage,'stale');
  await s.admin('refuse');
  assert.equal((await s.guest('mine')).stage,'refused');
  await s.admin('block');
  await s.admin('pause');
  assert.equal((await s.guest('begin')).stage,'paused');
  await s.admin('resume');
  assert.equal((await s.guest('begin')).stage,'blocked');
  await s.admin('unblock');
  const next=await s.scan();
  await s.guest('request',{ticket:next.ticket});
  await s.admin('approve');
  await s.admin('revoke');
  assert.equal((await s.guest('mine')).stage,'guest');
  assert.equal((await s.board()).notices.length,10);
});

test('并发模拟同票只计一次，6次/5分钟跨重启和暂停恢复', async () => {
  const s=setup();
  const visit=await s.apply();
  await s.admin('approve');
  const race=await Promise.all([s.guest('simulate',visit),s.guest('simulate',visit)]);
  assert.equal(race.filter(v=>v.stage==='done').length,1);
  for(let i=1;i<6;i++) {
    const {ticket}=await s.scan();
    assert.equal((await s.guest('simulate',{ticket})).stage,'done');
  }
  await s.admin('pause');
  await s.admin('resume');
  const limit=await s.guest('begin');
  assert.equal(limit.cause,'personal');
  assert.equal(limit.remaining,260000);
  assert.equal((await s.guest('begin')).stage,'limited');
  const after=await s.board();
  assert.equal(after.history.filter(e=>e.kind==='limited').length,1);
  assert.equal(after.daily.count,6);
  assert.equal(after.history.filter(e=>e.kind==='simulated').length,6);
  s.tick(260000);
  assert.equal((await s.guest('begin')).stage,'scan');
});

test('长期运行：面板仅留 60 条，不丢当天总次数，北京时间跨日归零',async()=>{
  const s=setup();
  const visit=await s.apply();
  await s.admin('approve');
  assert.equal((await s.guest('simulate',visit)).stage,'done');
  for(let i=0;i<31;i++){
    await s.admin('pause');
    await s.admin('resume');
  }
  const b=await s.board();
  assert.equal(b.history.length,60);
  assert.equal(b.notices.length,10);
  assert.equal(b.daily.count,1);
  const toMidnight=86400000-(1800000008000+28800000)%86400000;
  s.tick(toMidnight-1);
  assert.equal((await s.board()).daily.count,1);
  s.tick(1);
  assert.equal((await s.board()).daily.count,0);
  assert.equal((await s.guest('mine')).stage,'recheck');
});

test('并发拉黑后旧批准无效，迟到请求不能覆盖',async()=>{
  const s=setup();
  await s.apply();
  const b=await s.board();
  const [block,approve]=await Promise.all([s.admin('block',b),s.admin('approve',b)]);
  assert.equal(block.stage,'owner');
  assert.equal(approve.stage,'stale');
  assert.equal((await s.guest('mine')).stage,'blocked');
});

test('身份检查先于读库；配置改变、失联、坏数据、冲突或写入失败均拒绝',async()=>{
  const s=setup();
  assert.equal((await s.call('unknown','mine')).code,'ACCOUNT');
  assert.equal((await s.guest('dashboard')).code,'ROLE');
  assert.equal(s.store.reads,0);
  await s.apply();
  const b=await s.board();
  const row=s.store.row;
  const denied={rehearsal:true,stage:'denied',code:'SYSTEM'};
  for(const flag of ['offline','fail','conflict']){
    s.store[flag]=true;
    assert.deepEqual(await s.admin('approve',b),denied);
    s.store[flag]=false;
    assert.equal(s.store.row,row);
  }
  for(const bad of [null,{...row,rev:row.rev+1},{...row,payload:'{}'}]){
    s.store.row=bad;
    assert.deepEqual(await s.board(),denied);
  }
  s.store.row=row;
  s.config.testerBatch='b'.repeat(32);
  assert.deepEqual(await s.board(),denied);
});
