import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import service from './guest_entry_trial/service.js';
import policy from './guest_entry_policy.js';
import notice from './guest_entry_notice.js';
import samples from './guest_ble_probe/mini/samples.js';
import { sendPrivate } from '../agent/notify_storefront_owner.mjs';

function trial() {
  let time = 1800000000000, current;
  const digest = who => createHash('sha256').update('fixture:lab:' + who).digest('hex');
  const config = { env:'lab', appid:'fixture', owner:digest('owner'), testers:['a','b'].map(digest) };
  const cloud = { getWXContext: () => current };
  const run = service.createTrial({ cloud, config, ...policy, ...notice, now: () => time });
  function call(user, action, data = {}, wx = {}, raw) {
    current = { OPENID:user, APPID:'fixture', ENV:'lab', ...wx };
    return run({ action, ...data }, { environment:raw ?? JSON.stringify({ WX_OPENID:user, WX_APPID:'fixture' }) });
  }
  const board = () => call('owner','dashboard');
  function admin(action, id) {
    const { version, members } = board();
    return call('owner',action,{ version, id, request:members.find(m => m.id === id)?.request });
  }
  const tick = n => { time += n };
  function observe(user = 'a') {
    const { ticket } = call(user,'begin');
    tick(8000);
    return call(user,'observe',{ ticket, observed:true });
  }
  function approve(user = 'a') {
    const { ticket, id, stage } = observe(user);
    assert.equal(stage,'contact');
    assert.equal(call(user,'request',{ ticket }).stage,'waiting');
    assert.equal(admin('approve',id).stage,'owner');
    assert.equal(call(user,'status',{ ticket }).stage,'ready');
    return { ticket };
  }
  return { config, tick, call, board, admin, observe, approve };
}

test('仅匹配双重上下文、隔离环境和名单，禁止客户端指定权限或时间', () => {
  const { call, config, admin } = trial();
  assert.equal(call('a','begin').stage,'paused');
  admin('resume');
  for (const res of [call('unknown','begin'),call('a','dashboard'),call('a','resume'),
    call('a','begin',{ owner:true }),call('a','begin',{ time:1 }),call('a','begin',{ id:'g2' }),
    call('a','begin',{}, { ENV:'other' }),call('a','begin',{}, { FROM_APPID:'other' }),
    call('a','begin',{}, { APPID:'other' }),call('owner','dashboard',{}, {},'{}'),
    call('owner','dashboard',{}, {},'invalid'),call('a','begin',{}, {},{ WX_OPENID:'owner',WX_APPID:'fixture' })])
    assert.equal(res.stage,'denied');
  config.owner = '';
  assert.equal(call('a','begin').stage,'denied');
});

test('平台附加字段不误拒本人，嵌套身份和动作不能取得店主权限', () => {
  const { call, board } = trial();
  const extra = { metadata:{source:'phone',action:'resume',owner:true},
    userInfo:{openId:'owner'}, envName:'lab', platformTrace:'ignored' };
  const before = board();
  assert.deepEqual(call('owner','dashboard',extra),before);
  assert.equal(call('a','begin',extra).stage,'paused');
  assert.equal(call('a','dashboard',extra).code,'ROLE');
  assert.equal(call('owner','begin',extra).code,'ROLE');
  assert.equal(call('other','dashboard',extra).code,'ACCOUNT');
  assert.equal(call('owner','dashboard',extra,{},'{}').code,'CONTEXT');
  assert.equal(call('owner','dashboard',{...extra,envName:'other'}).code,'ENV');
  for (const field of ['owner','openid','role','time','_action','grant','userId','__proto__']) {
    const r=call('a','begin',{...extra,[field]:'owner'});
    assert.deepEqual(r,{rehearsal:true,stage:'denied',code:'INPUT'});
  }
  assert.deepEqual(board(),before);
});

test('部署名单仅接受原验收批次的顾客，缺少批次、旧摘要、其他微信都拒绝', () => {
  const { config, call, admin } = trial();
  const original = config.testers[0];
  config.testers = [original];
  config.testerBatch = '';
  assert.equal(call('owner','dashboard').stage,'denied');
  config.testerBatch = 'a'.repeat(32);
  assert.equal(admin('resume').stage,'owner');
  assert.equal(call('a','begin').stage,'denied');
  config.testers = [createHash('sha256').update(config.testerBatch + original).digest('hex')];
  assert.equal(call('a','begin').stage,'scan');
  assert.equal(call('b','begin').stage,'denied');
  assert.equal(call('a','dashboard').stage,'denied');
  assert.equal(call('owner','begin').stage,'denied');
});

test('新挑战、过早上报、跨人重放、旧审批与重启都不能误放行', () => {
  const { call, tick, board, admin, observe } = trial();
  admin('resume');
  const first = call('a','begin');
  assert.equal(call('a','observe',{ ticket:first.ticket, observed:true }).stage,'expired');
  const { ticket, id } = observe();
  assert.equal(call('b','status',{ ticket }).stage,'expired');
  assert.equal(call('a','simulate',{ ticket }).stage,'denied');
  call('a','request',{ ticket });
  const old = { version:board().version, id, request:ticket };
  assert.equal(call('a','begin').ticket,ticket);
  assert.equal(call('a','cancel',{ticket}).stage,'cancelled');
  const next = observe();
  call('a','request',{ ticket:next.ticket });
  assert.equal(call('owner','approve',old).stage,'stale');
  assert.equal(trial().call('owner','approve',old).stage,'stale');
  tick(300000);
  assert.equal(admin('approve',id).stage,'stale');
  assert.equal(call('a','status',{ ticket:next.ticket }).stage,'expired');
});

test('提交后足五分钟，刷新不续期；批准不能重置原来的三十秒', () => {
  const s=trial();
  s.admin('resume');
  const {ticket,id}=s.observe();
  s.tick(29000);
  assert.equal(s.call('a','request',{ticket}).remaining,300000);
  s.tick(299999);
  assert.equal(s.call('a','mine').remaining,1);
  assert.equal(s.board().members[0].seconds,1);
  assert.equal(s.admin('approve',id).members[0].state,'granted');
  assert.equal(s.call('a','status',{ticket}).stage,'recheck');
  assert.equal(s.call('a','simulate',{ticket}).stage,'expired');
  assert.equal(s.call('a','mine').stage,'recheck');
  s.admin('revoke',id);
  const next=s.observe();
  s.call('a','request',{ticket:next.ticket});
  s.tick(29000);
  s.admin('approve',id);
  assert.equal(s.call('a','mine',{ticket:next.ticket}).remaining,1000);
  s.tick(1000);
  assert.equal(s.call('a','simulate',{ticket:next.ticket}).stage,'expired');
});

test('撤销、黑名单、停用和拒绝使本次申请失效；恢复不能复用', () => {
  const { call, admin, approve, observe } = trial();
  admin('resume');
  const t = approve();
  admin('revoke','g1');
  assert.equal(call('a','simulate',t).stage,'expired');
  const { ticket } = observe();
  call('a','request',{ ticket });
  admin('refuse','g1');
  assert.equal(call('a','status',{ ticket }).stage,'refused');
  const another = approve();
  admin('block','g1');
  assert.equal(call('a','begin').stage,'blocked');
  admin('unblock','g1');
  assert.equal(call('a','simulate',another).stage,'expired');
  const final = approve();
  admin('pause');
  assert.equal(call('a','simulate',final).stage,'paused');
  admin('resume');
  assert.equal(call('a','simulate',final).stage,'expired');
});

test('每次只能模拟一次，5 分钟滚动 6 次，反复点击不延长等待', () => {
  const { call, admin, approve, observe, tick } = trial();
  admin('resume');
  for (let i = 0; i < 6; i++) {
    const t = i ? { ticket:observe().ticket } : approve();
    assert.equal(call('a','simulate',t).stage,'done');
    assert.notEqual(call('a','simulate',t).stage,'done');
    assert.equal(call('b','begin').cause,'shared');
  }
  assert.deepEqual(call('a','begin'),{ rehearsal:true, stage:'limited', cause:'personal', remaining:260000 });
  tick(259999);
  assert.equal(call('a','begin').remaining,1);
  tick(1);
  assert.equal(call('a','begin').stage,'scan');
});

test('店主飞书预览只含匿名事件，使用假私聊回执验收，缺回执拒绝', async () => {
  const { call, board, admin, approve } = trial();
  admin('resume');
  call('a','simulate',approve());
  const { notices } = board();
  assert.equal(notices.length,4);
  assert.match(notices[0].text,/模拟开门成功，未操作门锁/);
  assert.match(notices[1].text,/尚未开门/);
  assert.match(notices[2].text,/申请进店/);
  assert.doesNotMatch(JSON.stringify(notices),/OPENID|fixture|ticket|[a-f0-9]{32}/);
  const owner = { app_id:'fixture', open_id:'ou_fixture' };
  let receipt = true;
  const mock = async args => {
    if (args[0] === 'auth') return { appId:'fixture', identities:{ user:{openId:'ou_fixture'} } };
    assert.deepEqual(args.slice(0,7),['im','+messages-send','--as','bot','--user-id','ou_fixture','--text']);
    assert.match(args[7],/演练预览，未发送/);
    return { ok:true, data:receipt ? { message_id:'om_fixture' } : {} };
  };
  const probe = () => sendPrivate(notices[0].text,'fixture',owner,mock);
  await probe();
  receipt = false;
  await assert.rejects(probe(),/回执/);
});

function phone(server, median, actor = 'a') {
  let page, poll, update, now = 0, samplesTaken = 0;
  const calls = [];
  let modal;
  const wx = { showModal(opts){ modal=opts }, cloud:{ init() {}, async callFunction({data}) {
    calls.push(data);
    return { result: server.call(actor,data.action,data) };
  } } };
  const src = readFileSync(new URL('./guest_entry_trial/mini/entry.js',import.meta.url),'utf8');
  vm.runInNewContext(src,{
    Page(p) { page = p }, wx, getApp:() => ({trialEnv:'lab'}),
    Date:class extends Date { static now(){ return now } }, setTimeout(fn){ poll = fn }, clearTimeout(){ poll = null },
    setInterval(fn){ update = fn }, clearInterval(){ update = null },
    require(name) {
      if (name === './samples') return samples;
      assert.equal(name,'./scanner');
      return { scan(api,target,done) {
        samplesTaken++;
        server.tick(8000);
        done({median});
        return () => {};
      } };
    }
  });
  page.setData = patch => Object.assign(page.data,patch);
  page.onLoad();
  page.targetInput({detail:{value:'DEMO_ABCDE'}});
  return { page, calls, poll:() => poll(), scans:() => samplesTaken, confirm:()=>modal.success({confirm:true}),
    advance(ms){ now += ms; update() } };
}
const flush = () => new Promise(resolve => setImmediate(resolve));

test('同机切微信：后台保留申请，店主自动看到，长等待后须重新检测',async () => {
  const s=trial();
  s.admin('resume');
  const owner=phone(s,-64,'owner');
  const guest=phone(s,-64);
  await owner.page.send('dashboard');
  owner.page.onHide();
  guest.page.begin();
  await flush();
  const ticket=guest.page.ticket;
  await guest.page.send('request',{ticket});
  guest.page.onHide();
  s.tick(7000);
  assert.equal(s.board().members[0].waiting,true);
  owner.page.onShow();
  await flush();
  assert.equal(owner.page.data.members[0].waiting,true);
  assert.equal(owner.page.data.waiting,1);
  assert.equal(owner.page.data.today,'0 次');
  assert.equal(owner.page.data.logs[0].label,'申请进店');
  owner.page.historyFilter({currentTarget:{dataset:{filter:'simulated'}}});
  assert.equal(owner.page.data.logs.length,0);
  s.tick(60000);
  await owner.poll();
  const m=owner.page.data.members[0];
  assert.equal(m.waiting,true);
  owner.page.manage({currentTarget:{dataset:{action:'approve',id:m.id,request:m.request}}});
  await owner.poll();
  owner.confirm();
  await flush();
  guest.page.onShow();
  await flush();
  assert.equal(guest.page.data.stage,'recheck');
  assert.notEqual(s.call('a','simulate',{ticket}).stage,'done');
  guest.page.begin();
  await flush();
  assert.equal(guest.page.data.stage,'ready');
  assert.equal(guest.calls.some(c=>c.action==='simulate'),false);
});

test('提交后立即切走并退出，迟到回执不能撤单；重进可查看原申请或主动撤回',async () => {
  const s=trial();
  s.admin('resume');
  const guest=phone(s,-64);
  guest.page.begin();
  await flush();
  const ticket=guest.page.ticket;
  const sending=guest.page.send('request',{ticket});
  guest.page.onHide();
  guest.page.onUnload();
  await sending;
  assert.equal(guest.calls.some(c=>c.action==='cancel'),false);
  assert.equal(s.board().members[0].waiting,true);
  const again=phone(s,-64);
  await again.page.guest();
  assert.equal(again.page.ticket,ticket);
  assert.equal(again.page.data.stage,'waiting');
  assert.equal(again.scans(),0);
  await again.page.send('cancel',{ticket});
  assert.equal(s.board().members[0].waiting,false);
  assert.equal(s.admin('approve','g1').stage,'stale');
});

test('页面骑手零请求；远处约 35 步仅提示重测；门口信号不自动进店',async () => {
  const server = trial();
  server.admin('resume');
  const far = phone(server,-89);
  far.page.rider();
  assert.equal(far.calls.length + far.scans(),0);
  far.page.reset();
  await far.page.guest();
  far.page.targetInput({detail:{value:'DEMO_ABCDE'}});
  far.page.begin();
  await flush();
  assert.equal(far.page.data.stage,'retry');
  const { page, calls, poll } = phone(server,-64);
  await page.guest();
  page.begin();
  await flush();
  assert.equal(page.data.stage,'contact');
  assert.deepEqual(Object.keys(calls.find(c=>c.action==='observe')).sort(),['action','observed','ticket']);
  page.next({currentTarget:{dataset:{action:'request'}}});
  await flush();
  assert.equal(page.data.stage,'waiting');
  server.admin('approve',page.data.id);
  await poll();
  assert.equal(page.data.stage,'ready');
  assert.equal(calls.some(c => c.action === 'simulate'),false);
  await page.send('simulate',{ticket:page.ticket});
  assert.equal(page.data.stage,'done');
  page.begin();
  await flush();
  assert.equal(page.data.stage,'ready');
  page.onHide();
  assert.equal(server.call('a','simulate',{ticket:calls.at(-1).ticket}).stage,'expired');
});

test('页面只显示固定诊断编号，不回显请求内容', () => {
  const {page} = phone(trial(),-64);
  for (const [code,tag] of Object.entries({ROLE:'R1',CONTEXT:'C1',ACCOUNT:'A1',ENV:'E1',
      CONFIG:'E2',INPUT:'P1',SYSTEM:'S1',untrusted:'D1'})) {
    page.show({stage:'denied',code});
    assert.ok(page.data.hint.includes(tag));
    assert.ok(!page.data.hint.includes('untrusted'));
  }
});

test('限频弹窗说明原因和剩余时间，到期只允许重新检测', () => {
  const { page, advance, calls } = phone(trial(),-64);
  page.show({stage:'limited',cause:'personal',remaining:61000});
  assert.equal(page.data.popup,true);
  assert.match(page.data.hint,/5 分钟.*6 次/);
  assert.equal(page.data.timer,'1 分 1 秒');
  advance(60000);
  assert.equal(page.data.timer,'1 秒');
  advance(1000);
  assert.equal(page.data.stage,'retry');
  assert.equal(page.data.popup,false);
  assert.equal(calls.length,0);
});
