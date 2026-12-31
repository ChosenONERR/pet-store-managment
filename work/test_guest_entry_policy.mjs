import { test } from 'node:test';
import assert from 'node:assert/strict';
import policy from './guest_entry_policy.js';
import flow from './guest_entry_flow.js';

function apply(demo, path, time) {
  let s;
  for (const event of path.split(' ')) s = demo.act(event,time);
  return s;
}

function memory() {
  const data = new Map();
  return { getItem: k=>data.get(k), setItem: (k,v)=>data.set(k,v) };
}

test('黑名单撤销旧授权、切换身份不串号、移除须重新核准', () => {
  const d = flow.createGuestDemo();
  assert.equal(apply(d,'guest request approve block enter',100).issued,0);
  assert.equal(apply(d,'g02 guest',101).screen,'contact');
  assert.equal(apply(d,'request approve',102).approved,true);
  const first=apply(d,'g01 guest approve',103);
  assert.deepEqual(first.members,['blocked','granted','new']);
  assert.equal(first.screen,'refused');
  assert.equal(apply(d,'unblock guest',104).screen,'contact');
  assert.equal(apply(d,'g02 guest',105).screen,'ready');
  assert.equal(apply(d,'revoke scan guest',106).screen,'contact');
});

test('一键停用同时作废待审批及已准入的临时凭证；恢复后不补开', () => {
  const p=policy.createGuestPolicy();
  for(const id of ['g01','g02']){
    p.verify(id,1,100);
    assert.equal(p.guest.request(id,1,110),true);
  }
  assert.equal(p.owner.decide('g01',1,true,120),true);
  assert.equal(p.owner.setEnabled(false,130),true);
  assert.equal(p.verify('g03',1,140),false);
  assert.equal(p.resetDemo(),false);
  p.owner.setEnabled(true,150);
  assert.equal(p.verify('g02',1,155),false);
  assert.equal(p.verify('g01',1,155),false);
  assert.equal(p.owner.decide('g02',1,true,160),false);
  assert.equal(p.guest.consume('g01',1,160).reason,'denied');
  assert.equal(p.verify('g01',2,170),true);
  assert.equal(p.guest.consume('g01',2,180).simulated,true);
});

test('乱序、已消费和已取消的同一轮验证不能重复使用',()=>{
  const p=policy.createGuestPolicy();
  p.verify('g09',8,100);
  p.guest.request('g09',8,100);
  assert.equal(p.verify('g09',7,110),false);
  assert.equal(p.owner.decide('g09',8,true,120),true);
  assert.equal(p.guest.consume('g09',8,130).simulated,true);
  assert.equal(p.verify('g09',8,40000),false);
  assert.equal(p.verify('g09',9,40000),true);
  p.guest.cancel('g09');
  assert.equal(p.verify('g09',9,41000),false);
});

test('同一时刻两位已核准顾客不重复放行，达到间隔后仍需新验证', () => {
  const p=policy.createGuestPolicy();
  for (const id of ['g01','g02']){
    p.verify(id,1,100); p.guest.request(id,1,100);
    p.owner.decide(id,1,true,100);
  }
  p.guest.consume('g01',1,200);
  assert.deepEqual(p.guest.consume('g02',1,200),{reason:'limited',cause:'shared',until:5200});
  assert.equal(p.guest.consume('g02',1,5200).reason,'denied');
  p.verify('g02',2,5200);
  assert.equal(p.guest.consume('g02',2,5200).simulated,true);
});

test('同一顾客可立即连开六次；第七次拦截，重复尝试不延长等待', () => {
  const d=flow.createGuestDemo();
  apply(d,'guest request approve enter',100);
  for(let n=2;n<=6;n++) assert.equal(apply(d,'scan guest enter',100).issued,n);
  const limited=apply(d,'scan guest enter',100);
  assert.equal(limited.screen,'limited');
  assert.equal(limited.limitCause,'personal');
  assert.equal(limited.seconds,300);
  assert.equal(apply(d,'scan guest',240100).seconds,60);
  assert.equal(d.view(300099).seconds,1);
  assert.equal(d.view(300100).seconds,0);
  assert.equal(d.act('enter',300100).issued,6);
  assert.equal(apply(d,'guest enter',300100).issued,7);
});

test('滚动五分钟逐次释放名额，撤销再批、时钟回拨和刷新不能重置计数', () => {
  const storage=memory();
  const d=flow.createGuestDemo({storage});
  apply(d,'guest request approve enter',100);
  assert.equal(apply(d,'scan guest',99).screen,'fault');
  for(let i=1;i<5;i++) apply(d,'scan guest enter',100+i*10000);
  assert.equal(apply(d,'revoke scan guest request approve enter',50100).issued,6);
  const reboot=flow.createGuestDemo({storage});
  assert.equal(apply(reboot,'guest',300099).seconds,1);
  assert.equal(apply(reboot,'guest enter',300100).screen,'done');
  assert.equal(apply(reboot,'scan guest',300100).seconds,10);
});

test('其他顾客仅需等五秒，不共用个人上限',()=>{
  const d=flow.createGuestDemo();
  apply(d,'guest request approve enter',100);
  for(let i=1;i<6;i++) apply(d,'scan guest enter',100);
  const other=apply(d,'g02 guest',100);
  assert.equal(other.limitCause,'shared');
  assert.equal(other.seconds,5);
  assert.equal(apply(d,'guest request approve enter',5100).issued,7);
  assert.equal(apply(d,'g01 guest',5100).seconds,295);
});

test('标签页刷新保留暂停与黑名单，不保留临时申请；异常存储停止放行', () => {
  const storage=memory();
  apply(flow.createGuestDemo({storage}),'block g02 guest request pause',100);
  const d=flow.createGuestDemo({storage});
  assert.equal(d.act('reset',200).enabled,false);
  assert.equal(apply(d,'resume guest',201).screen,'refused');
  assert.equal(apply(d,'g02 approve',202).approved,false);
  for(const broken of [{getItem:()=>'{bad'}, {getItem:()=>null,setItem(){throw Error();}}]){
    const failed=flow.createGuestDemo({storage:broken});
    const s=apply(failed,'guest request approve enter',210);
    assert.equal(s.mode,'fault');
    assert.equal(s.issued,0);
    assert.equal(apply(failed,'scan rider',211).screen,'rider');
  }
});

test('角色分离、拒绝重复审批和未知顾客，演练事件不可变', () => {
  const p=policy.createGuestPolicy();
  assert.equal(p.guest.decide,undefined);
  assert.throws(()=>p.verify('__proto__',1,100));
  assert.equal(p.owner.decide('g01',10,true,100),false);
  p.verify('g01',10,100);
  p.guest.request('g01',10,100);
  assert.equal(p.owner.decide('g01',10,'yes',101),false);
  assert.equal(p.owner.decide('g01',10,true,102),true);
  assert.equal(p.owner.decide('g01',10,true,103),false);
  const s=apply(flow.createGuestDemo(),'guest request approve enter',105);
  assert.deepEqual(s.events.map(x=>x.kind),['simulated','approve','request']);
  assert.throws(()=>{s.events[0].kind='unlocked';});
});
