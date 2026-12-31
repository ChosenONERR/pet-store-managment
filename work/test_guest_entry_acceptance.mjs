import test from 'node:test';
import assert from 'node:assert/strict';
import {watchSession} from './guest_entry_watch.mjs';
import {attendedTransport} from './guest_entry_lock.mjs';
import {createOwnerNotifier} from './guest_entry_lark.mjs';

const event=(revision,kind='request')=>({revision,kind,time:3000,source:'rehearsal',id:'g1'});
const snapshot=(revision,...notices)=>({policy:{revision},notices});

test('只发启动后的匿名通知，乱序列表按时间发，重复轮询无重复私聊',async()=>{
  const sent=[];
  let state=snapshot(2,event(2));
  const poll=watchSession({read:async()=>state,now:()=>4000,send:async(...args)=>sent.push(args)});
  assert.equal(await poll(),0);
  state=snapshot(5,event(5,'limited'),event(4,'simulated'),event(3),event(2));
  assert.equal(await poll(),3);
  assert.equal(await poll(),0);
  assert.match(sent[0][0],/店主核对入口/);
  assert.match(sent[1][0],/模拟开门成功/);
  assert.match(sent[2][0],/6 次/);
  assert.ok(sent.every(([text])=>text.includes('不会开锁')));
  assert.equal(new Set(sent.map(m=>m[1])).size,3);
});

test('遗漏事件、伪造设备回执、过期或发送异常都停止，不补发',async()=>{
  for(const [bad,expected] of [[snapshot(4,event(4)),0],[snapshot(2,event(2,'unlocked')),0],
    [snapshot(2,{...event(2),time:0}),0],[snapshot(2,event(2)),1]]){
    let calls=0;
    let state=snapshot(1);
    const poll=watchSession({read:async()=>state,now:()=>301000,send:async()=>{calls++;throw Error()}});
    await poll();
    state=bad;
    await assert.rejects(poll());
    await assert.rejects(poll());
    assert.equal(calls,expected);
  }
});

function fixture() {
  const permit={source:'attended-owner',issuedAt:1000,lockId:12,id:'g1',approved:true,reserved:true,revision:4};
  const sent=[],requests=[];
  const notifier=createOwnerNotifier({enabled:true,owner:async()=>({open_id:'ou_test',app_id:'app'}),
    invoke:async args=>{
      if(args[0]==='auth')return {appId:'app',identities:{user:{openId:'ou_test'}}};
      sent.push(args[7]);
      return {ok:true,data:{message_id:'accepted'}};
    }});
  const opts={lockId:12,clientId:'test',accessToken:'fixture',claim:async()=>permit,active:async()=>true,
    report:notifier.deliver,now:()=>1001,request:async(url,args)=>{
      requests.push({url,args});
      return {status:200,json:async()=>({errcode:0})};
    }};
  return {opts,permit,sent,requests};
}

test('默认关闭，演练、错锁、未批准、已停用、过期或未预留均零请求',async()=>{
  const {opts,permit,requests}=fixture();
  for(const change of [{},{enabled:true,active:async()=>false},{enabled:true,now:()=>16000},
    ...[{lockId:13},{approved:false},{source:'rehearsal'},{reserved:false}].map(p=>({
      enabled:true,claim:async()=>({...permit,...p})}))]){
    assert.equal((await attendedTransport({...opts,...change})()).attempted,false);
  }
  assert.equal(requests.length,0);
});

test('合成设备成功回执只消费一次，仅官方固定地址，不允许客户端指定门锁',async()=>{
  const {opts,requests,sent}=fixture();
  const run=attendedTransport({...opts,enabled:true});
  const [a,b]=await Promise.all([run({lockId:99}),run()]);
  assert.deepEqual(a,{status:'unlocked',attempted:true,notified:true});
  assert.equal(b.attempted,false);
  assert.equal(requests.length,1);
  assert.equal(requests[0].url,'https://cnapi.ttlock.com/v3/lock/unlock');
  assert.equal(requests[0].args.body.get('lockId'),'12');
  assert.equal(requests[0].args.redirect,'error');
  assert.match(sent[0],/已解锁/);
});

test('接口错误、网络超时、缺失回执及通知失败不可重开',async()=>{
  const {opts}=fixture();
  for(const code of [-4043,'0',null,undefined]){
    let attempts=0,reported;
    const run=attendedTransport({...opts,enabled:true,request:async()=>{
      attempts++;
      if(code===undefined)throw Error();
      return {status:200,json:async()=>({errcode:code})};
    },report:async e=>{reported=e;throw Error()}});
    const r=await run();
    assert.equal(r.status,code===-4043?'failed':'uncertain');
    assert.equal(reported.kind,r.status);
    assert.equal(r.notified,false);
    assert.equal((await run()).attempted,false);
    assert.equal(attempts,1);
  }
});
