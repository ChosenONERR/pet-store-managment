import test from 'node:test';
import assert from 'node:assert/strict';
import service from './guest_entry_self.js';
import page from './guest_entry_self_page.js';

function fixture() {
  let time=1800000000000;
  const advance=ms=>{time+=ms};
  const {guests,owner}=service.createSelfService(()=>time);
  const [a,b]=guests;
  const entered=()=>owner.view('g1').events.filter(e=>e.kind==='simulated').length;
  function scan(guest=a) {
    const next=guest.enter('front');
    assert.equal(next.stage,'scan');
    advance(3500);
    return guest.act('observe',next.number,true);
  }
  function apply() {
    const {stage,number}=scan();
    assert.equal(stage,'contact');
    assert.equal(a.act('apply',number).stage,'waiting');
    return number;
  }
  function approve() {
    const number=apply();
    assert.ok(owner.decide('g1',number,true));
    assert.equal(a.act('status',number).stage,'ready');
    return number;
  }
  return {advance, owner, entered, scan, apply, approve, a, b};
}

test('公共入口只选固定目标，地址、访客身份、审核权限均不能由扫码参数提供',()=>{
  const {a,owner,entered}=fixture();
  for(const v of [undefined,'','DEMO_FRONT01','front?approved=1',{door:'front',id:'g2'}])
    assert.equal(a.enter(v).stage,'invalid');
  const {number,target}=a.enter('front');
  assert.equal(target,'DEMO_FRONT01');
  assert.equal(a.act('approve',number).stage,'invalid');
  assert.equal(a.act('observe',number,true).stage,'retry');
  assert.equal(owner.view('g1').state,'new');
  assert.equal(entered(),0);
});

test('首次核对、老客免复批，每次重新检测并手动点击，重复确认无效',()=>{
  const {a,b,owner,entered,approve,scan}=fixture();
  const first=approve();
  assert.equal(entered(),0);
  assert.equal(b.act('confirm',first).stage,'expired');
  assert.equal(a.act('confirm',first).stage,'done');
  assert.notEqual(a.act('confirm',first).stage,'done');
  const second=scan();
  assert.equal(second.stage,'ready');
  assert.equal(owner.view('g1').request,null);
  assert.equal(entered(),1);
  assert.equal(a.act('confirm',second.number).stage,'done');
  assert.equal(entered(),2);
  assert.equal(owner.view('g2').state,'new');
});

test('切换账号保留待审申请，撤回和过期申请不接受迟到的审批',()=>{
  for(const mode of ['cancel','expire','stale','refuse']){
    const {a,owner,advance,apply,entered}=fixture();
    const number=apply();
    assert.equal(a.enter('front').number,number);
    if(mode==='cancel')a.act('cancel',number);
    if(mode==='expire')advance(300000);
    if(mode==='stale')assert.equal(owner.decide('g1',number+1,true),false);
    if(mode==='refuse'){
      assert.equal(owner.decide('g1',number,false),true);
      assert.equal(a.act('status',number).stage,'refused');
    }
    if(mode!=='stale')assert.equal(owner.decide('g1',number,true),false);
    assert.equal(owner.view('g1').state,'new');
    assert.equal(entered(),0);
  }
});

test('12 秒边界需复查，复查不能沿用点击，也不能延长 5 分钟期限',()=>{
  const {a,approve,advance,entered}=fixture();
  const number=approve(),deadline=a.act('status',number).until;
  advance(12000);
  const check=a.act('confirm',number);
  assert.equal(check.stage,'scan');
  advance(3500);
  const result=a.act('observe',check.number,true);
  assert.equal(result.stage,'ready');
  assert.equal(result.until,deadline);
  assert.equal(entered(),0);
  assert.equal(a.act('confirm',number).stage,'expired');
  advance(284500);
  assert.equal(a.act('confirm',check.number).stage,'expired');
  assert.equal(entered(),0);
});

test('超时审批前信号已过期，顾客复查成功后再次主动点击才可进店',()=>{
  const {a,apply,advance,entered,owner}=fixture();
  const number=apply();
  advance(60000);
  assert.equal(owner.decide('g1',number,true),true);
  const check=a.act('confirm',number);
  assert.equal(check.stage,'scan');
  advance(3200);
  assert.equal(a.act('observe',check.number,true).stage,'ready');
  assert.equal(entered(),0);
  assert.equal(a.act('confirm',check.number).stage,'done');
});

test('停用、拉黑、撤权与离开页面后，旧确认均不会开门',()=>{
  for(const action of ['pause','block','revoke','cancel']){
    const {a,approve,entered,owner}=fixture();
    const number=approve();
    if(action==='pause'){owner.enable(false);owner.enable(true)}
    else if(action==='cancel')a.act('cancel',number);
    else owner.manage('g1',action);
    assert.notEqual(a.act('confirm',number).stage,'done');
    if(action==='block'){
      assert.equal(a.enter('front').stage,'blocked');
      owner.manage('g1','unblock');
      assert.equal(owner.view('g1').state,'new');
    }
    assert.equal(entered(),0);
  }
});

test('不同访客间隔 5 秒，同一访客 5 分钟最多 6 次，等待时间结束仍须重测',()=>{
  const {a,b,approve,entered,advance,scan}=fixture();
  let number=approve();
  for(let i=0;i<6;i++){
    if(i)number=scan().number;
    assert.equal(a.act('confirm',number).stage,'done');
  }
  assert.equal(a.enter('front').cause,'personal');
  assert.equal(b.enter('front').cause,'shared');
  advance(5000);
  assert.equal(b.enter('front').stage,'scan');
  advance(277500);
  assert.equal(a.enter('front').stage,'scan');
  assert.equal(entered(),6);
});

test('进入页面自动采样，迟到回调、重复点击、信号偏弱和切后台不会误放行',()=>{
  const {a,advance,owner,entered}=fixture();
  const results=[],callbacks=[];
  const screen=()=>results.at(-1);
  const client=page.createSelfPage({guest:a,render:v=>results.push(v),scan:(target,done)=>{
    assert.equal(target,'DEMO_FRONT01');
    callbacks.push(done);
    return ()=>done({error:'cancelled'});
  }});
  const sample=median=>{advance(3500);callbacks.at(-1)({median})};
  client.enter('front');
  assert.equal(screen().stage,'scan');
  assert.equal('target' in screen(),false);
  client.leave();sample(-60);
  assert.equal(screen().stage,'idle');
  client.enter('front');sample(-90);
  assert.equal(screen().stage,'retry');
  client.enter('front');sample(-60);
  const n=screen().number;
  client.tap('apply',n);client.leave();client.enter('front');
  assert.equal(screen().stage,'waiting');
  owner.decide('g1',n,true);
  client.refresh();
  assert.equal(screen().stage,'ready');
  client.leave();client.tap('confirm',n);
  assert.equal(entered(),0);
  client.enter('front');sample(-62);
  const back=screen().number;
  client.tap('confirm',n);
  assert.equal(entered(),0);
  client.tap('confirm',back);client.tap('confirm',back);
  assert.equal(entered(),1);
});

test('店主审批耗时过长自动复查，顾客停留超时则提示重测，复查不代替点击',()=>{
  const {a,advance,owner,entered}=fixture();
  let screen,finish;
  const client=page.createSelfPage({guest:a,render:value=>{screen=value},
    scan:(_,done)=>{finish=done}});
  const pass=()=>{advance(3500);finish({median:-62})};
  client.enter('front');pass();
  client.tap('apply',screen.number);
  advance(60000);
  owner.decide('g1',screen.number,true);
  client.refresh();
  assert.equal(screen.rechecking,true);
  pass();
  const deadline=screen.until;
  assert.equal(screen.action,'confirm');
  advance(12000);
  client.refresh();
  assert.equal(screen.action,'recheck');
  client.tap('confirm',screen.number);
  assert.equal(screen.action,'recheck');
  client.tap('recheck',screen.number);
  assert.equal(screen.rechecking,true);
  pass();
  assert.equal(screen.until,deadline);
  assert.equal(entered(),0);
  client.tap('confirm',screen.number);
  assert.equal(entered(),1);
});

test('模拟微信页面直接扫码自动开始，无须手填地址，未开启蓝牙只显示提示',()=>{
  const {a,entered}=fixture();
  let calls=0;
  const wx={openBluetoothAdapter({fail}){calls++;fail({errCode:10001})}};
  const mini=page.createSelfMiniPage(a,wx);
  mini.setData=patch=>Object.assign(mini.data,patch);
  mini.onLoad({door:'front',target:'untrusted',approved:true});
  try{
    mini.onShow();
    assert.equal(calls,1);
    assert.equal(mini.data.screen.stage,'retry');
    assert.match(mini.data.screen.hint,/蓝牙/);
    assert.equal(entered(),0);
  }finally{mini.onUnload()}
});
