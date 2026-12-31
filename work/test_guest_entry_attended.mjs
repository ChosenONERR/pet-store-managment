import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {prepare} from './guest_entry_attended.mjs';

function fixture(change={}) {
  let clock=1000, reserves=0, sends=0, checks=0;
  const pin=createHash('sha256').update('123:FEED11112222').digest('hex');
  const read=async route=>{
    if(route.endsWith('queryOpenState')) checks++;
    return ({
      'oauth2/token':{access_token:'fake'},
      'v3/lock/detail':{lockId:123,lockMac:'fe:ed:11:11:22:22'},
      'v3/gateway/listByLock':{list:[{gatewayId:4}]},
      'v3/gateway/detail':{gatewayId:4,gatewayVersion:2,isOnline:1},
      'v3/lock/queryOpenState':{state:0},...change
    })[route];
  };
  const options={claimOnce:async()=>{reserves++},request:async()=>{
    sends++;return {status:200,json:async()=>({errcode:0})};
  }};
  return {run:()=>prepare(['test','test','test','test','123'],{pin,expires:50000,read,now:()=>clock}),
    stats:()=>({reserves,sends,checks}),tick:n=>{clock+=n},options};
}

test('不同锁、错网关、网关离线、状态未知均中止',async()=>{
  for(const change of [
    {'v3/lock/detail':{lockId:123,lockMac:'DEADBEEF1234'}},
    {'v3/lock/detail':{lockId:124,lockMac:'FEED11112222'}},
    {'v3/gateway/listByLock':{list:[{gatewayId:4},{gatewayId:5}]}},
    {'v3/gateway/detail':{gatewayId:4,gatewayVersion:2,isOnline:0}},
    {'v3/lock/queryOpenState':{state:2}}]){
    const s=fixture(change);
    await assert.rejects(s.run());
    assert.equal(s.stats().sends,0);
  }
});

test('确认后重查锁状态，重复并发只有一次预留、一次模拟发送',async()=>{
  const s=fixture(),confirm=await s.run();
  const send=()=>confirm('CONFIRM_ONCE',s.options);
  assert.deepEqual(await Promise.all([send(),send()]),['unlocked','blocked']);
  assert.deepEqual(s.stats(),{reserves:1,sends:1,checks:2});
});

test('拒绝取消、过期、二次核对失败、占用冲突和窗口退出',async()=>{
  for(const reason of ['cancel','expired','changed','busy','closed']){
    const state={state:0};
    const s=fixture({'v3/lock/queryOpenState':state}),confirm=await s.run();
    if(reason==='expired')s.tick(15000);
    if(reason==='changed')state.state=1;
    if(reason==='busy')s.options.claimOnce=async()=>{throw Error()};
    if(reason==='closed')s.options.active=()=>false;
    assert.equal(await confirm(reason==='cancel'?'CANCEL':'CONFIRM_ONCE',s.options),'blocked');
    assert.equal(await confirm('CONFIRM_ONCE',s.options),'blocked');
    assert.equal(s.stats().sends,0);
  }
});

test('无回执不能重试',async()=>{
  const s=fixture(),confirm=await s.run();
  let n=0;
  s.options.request=async()=>{n++;throw Error()};
  assert.equal(await confirm('CONFIRM_ONCE',s.options),'uncertain');
  assert.equal(await confirm('CONFIRM_ONCE',s.options),'blocked');
  assert.equal(n,1);
});
