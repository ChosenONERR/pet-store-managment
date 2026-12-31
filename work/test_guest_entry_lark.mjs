import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createOwnerNotifier} from './guest_entry_lark.mjs';
import flow from './guest_entry_flow.js';

const event = {source:'owner-worker',kind:'unlocked',id:'g08',time:1780000000000,revision:5};
function fake(options={}) {
  const calls=[];
  const messages=[];
  const owner = async()=>({open_id:'ou_fixture', app_id:'fixture'});
  async function invoke(args){
    calls.push(args[0]);
    if(args[0]==='auth') return {appId:'fixture',identities:{user:{openId:options.mismatch?'ou_other':'ou_fixture'}}};
    messages.push(args);
    if(options.fail) throw Error('sensitive');
    return {ok:true, data:options.incomplete?{}:{message_id:'om_fixture'}};
  }
  return {calls,messages,...createOwnerNotifier({enabled:options.enabled,owner,invoke})};
}

test('默认仅预览；模拟开门、自由文本和非匿名顾客编号禁止外发',async()=>{
  const a=fake();
  assert.equal((await a.deliver(event)).status,'preview');
  assert.deepEqual(a.calls,[]);
  const b=fake({enabled:true});
  for (const part of [{kind:'simulated'},{kind:'unknown'},{id:'ou_fixture'},{kind:'pause'}]) {
    await assert.rejects(b.deliver({...event,...part}));
  }
  assert.deepEqual(b.calls,[]);
});

test('收件人不一致停止，只有店主机器人私聊，审批不冒充开门', async()=>{
  const wrong=fake({enabled:true,mismatch:true});
  await assert.rejects(wrong.deliver(event), /未确认送达/);
  assert.deepEqual(wrong.calls,['auth']);
  const ok=fake({enabled:true});
  await ok.deliver({...event,kind:'approve',extra:'private'});
  assert.deepEqual(ok.messages[0].slice(0,7),['im','+messages-send','--as','bot','--user-id','ou_fixture','--text']);
  assert.match(ok.messages[0][7],/尚未开门/);
  assert.doesNotMatch(ok.messages[0][7],/private|已解锁/);
});

test('演练历史全部只允许预览，不能触发飞书身份读取或发送', async()=>{
  const rehearsal=flow.createGuestDemo();
  const sender=fake({enabled:true});
  for(const action of ['guest','request','approve','enter','block','unblock','pause','resume'])
    rehearsal.act(action,100);
  assert.equal(rehearsal.view(101).events.length,7);
  for(const e of rehearsal.view(101).events) {
    await assert.rejects(sender.deliver(e),/禁止发送/);
    assert.equal((await fake().deliver(e)).status,'preview');
  }
  assert.deepEqual(sender.calls,[]);
});

test('同时触发和重复投递只发一次，异常回执不能误报成功',async()=>{
  const good=fake({enabled:true});
  const a=good.deliver(event);
  assert.equal((await good.deliver(event)).status,'sending');
  assert.equal((await a).status,'sent');
  assert.equal((await good.deliver(event)).status,'sent');
  assert.equal(good.messages.length,1);
  for(const opt of [{enabled:true,incomplete:true},{enabled:true,fail:true}]){
    const b=fake(opt);
    await assert.rejects(b.deliver(event),/未确认送达/);
    await assert.rejects(b.deliver(event),/手动重试/);
    assert.equal(b.messages.length,1);
    opt.fail=opt.incomplete=false;
    await b.deliver(event,{retry:true});
    assert.equal(b.messages.length,2);
    const keys=b.messages.map(args=>args[args.indexOf('--idempotency-key')+1]);
    assert.equal(keys[0],keys[1]);
    assert.ok(keys[0].length<=50);
  }
});
