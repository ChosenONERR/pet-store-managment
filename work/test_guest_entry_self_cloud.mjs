import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import backend from './guest_entry_self_cloud.js';
import phone from './guest_entry_self_phone.js';

const hash=text=>createHash('sha256').update(text).digest('hex');
const batch='c'.repeat(32);
const config={env:'test',appid:'demo',owner:hash('demo:test:owner'),testerBatch:batch,
  testers:[hash(batch+hash('demo:test:visitor'))]};
const digest=hash('test');
function setup(){
  let time=1800000000000;
  const db={row:backend.initialRow(config),reads:0,writes:0};
  function collection(name){
    assert.equal(name,'guest_trial_state_v1');
    return {where(q){
      assert.equal(q._id,'self_v1');
      return {
        async get(){
          db.reads++;
          return {data:[structuredClone(db.row)]};
        },
        async update({data}){
          if(db.fail)throw Error();
          if(q.rev!==db.row.rev||q.checksum!==db.row.checksum)return {stats:{updated:0}};
          db.writes++;
          db.row={...db.row,...data};
          return {stats:{updated:1}};
        }
      };
    }};
  }
  const call=(user,event)=>{
    const cloud={getWXContext:()=>({APPID:'demo',ENV:'test',OPENID:user}),database:()=>({collection})};
    return backend.service({config,cloud,now:()=>time})(event,{environment:{WX_OPENID:user,WX_APPID:'demo'}});
  };
  const guest=(action,data)=>call('visitor',{selfVersion:1,action,...data});
  const owner=(action,data)=>call('owner',{selfVersion:1,action,...data});
  async function manage(action,fields){
    const b=await owner('enter');
    return owner(action,{version:b.version,id:'g1',request:b.members[0]?.request,...fields});
  }
  const tick=ms=>{time+=ms};
  async function scan(){
    const r=await guest('enter');
    assert.equal(r.stage,'scan');
    tick(3500);
    return guest('observe',{ticket:r.ticket,observed:true});
  }
  async function request(){
    assert.equal((await manage('resume',{digest})).paused,false);
    const {ticket}=await scan();
    assert.equal((await guest('request',{ticket})).stage,'waiting');
    return {ticket};
  }
  return {db,tick,call,owner,guest,manage,scan,request};
}

test('独立演练仅原双微信，旧协议、错误角色、额外身份和真实开锁动作在读库前拒绝',async()=>{
  const {db,guest,owner,call}=setup();
  for(const r of [await guest('resume'),await owner('simulate'),await guest('unlock'),
    await call('other',{selfVersion:1,action:'enter'}),await guest('enter',{role:'owner'}),
    await guest('enter',{selfVersion:0})])assert.equal(r.stage,'denied');
  assert.equal(db.reads,0);
  assert.equal((await guest('enter')).stage,'paused');
  assert.equal((await owner('enter')).configured,false);
});
test('仅店主可首次设置，暂停恢复不能替换目标，撤权后重测须重新申请',async()=>{
  const {guest,manage,scan,request}=setup();
  assert.equal((await manage('resume',{digest:'DEMO_FRONT01'})).stage,'denied');
  await request();
  await manage('approve');
  assert.equal((await manage('pause')).paused,true);
  assert.equal((await manage('resume',{digest:hash('other')})).stage,'denied');
  await manage('resume');
  assert.equal((await guest('enter')).digest,digest);
  const ready=await scan();
  assert.equal(ready.stage,'ready');
  await manage('revoke');
  assert.notEqual((await guest('simulate',{ticket:ready.ticket})).stage,'done');
  assert.equal((await scan()).stage,'contact');
});
test('切换微信恢复待审，冷启动免复批，模拟消费并发仅一次',async()=>{
  const {guest,manage,request,scan,db}=setup();
  const q=await request();
  assert.equal((await guest('enter')).ticket,q.ticket);
  await manage('approve');
  const r=await scan();
  assert.equal(r.stage,'ready');
  assert.notEqual(r.ticket,q.ticket);
  const results=await Promise.all([guest('simulate',{ticket:r.ticket}),guest('simulate',{ticket:r.ticket})]);
  assert.equal(results.filter(r=>r.stage==='done').length,1);
  assert.equal((await scan()).stage,'ready');
  assert.equal(JSON.parse(db.row.payload).snapshot.daily.count,1);
});
test('15 秒扫描、12 秒信号边界和慢审批后复查均按服务端时间，复查不延长 5 分钟',async()=>{
  const {guest,manage,request,tick,scan}=setup();
  const q=await request();
  tick(60000);
  await manage('approve');
  assert.equal((await guest('status',q)).fresh,0);
  assert.equal((await guest('simulate',q)).stage,'recheck');
  const r=await scan();
  assert.equal(r.remaining,296500);
  tick(12000);
  assert.equal((await guest('simulate',{ticket:r.ticket})).stage,'recheck');
  const s=await guest('begin');
  tick(15000);
  assert.equal((await guest('observe',{ticket:s.ticket,observed:true})).stage,'expired');
  const next=await scan();
  tick(next.remaining);
  assert.notEqual((await guest('simulate',{ticket:next.ticket})).stage,'done');
});
test('数据库写失败、行损坏及缺失都不返回成功，不重置、不回退',async()=>{
  const {guest,manage,request,db}=setup();
  const q=await request();
  await manage('approve');
  db.fail=true;
  assert.equal((await guest('simulate',q)).stage,'denied');
  db.row.checksum=hash('wrong');
  assert.equal((await guest('enter')).stage,'denied');
  db.row=null;
  assert.equal((await guest('enter')).stage,'denied');
  assert.equal(db.row,null);
});
test('顾客使用现场验收的默认扫描模式，允许即时重复上报，取消即停止',()=>{
  let options,stopped=0,closed=0;
  const wx={getDeviceInfo:()=>({platform:'android'}),
    openBluetoothAdapter:o=>o.success(),onBluetoothDeviceFound(){},offBluetoothDeviceFound(){},
    startBluetoothDevicesDiscovery(o){options=o;o.success()},
    stopBluetoothDevicesDiscovery(){stopped++},closeBluetoothAdapter(){closed++}};
  const stop=phone.listen(wx,{},hash,()=>{});
  stop();
  assert.equal(options.powerLevel,undefined);
  assert.equal(options.allowDuplicatesKey,true);
  assert.equal(options.interval,0);
  assert.deepEqual([stopped,closed],[1,1]);
});
test('核对到可确认的分段耗时仅在手机显示，点确认后保留，重进清空',async t=>{
  let time=1800000000000,finish;
  t.mock.method(Date,'now',()=>time);
  const wx={cloud:{async callFunction({data}){
    assert.doesNotMatch(JSON.stringify(data),/timing|sample|setup|elapsed|total/i);
    time+=data.action==='enter'?600:400;
    const stage={enter:'scan',observe:'ready',simulate:'done'}[data.action];
    return {result:{selfVersion:1,stage,ticket:'fake',fresh:12000}};
  }}};
  const page=phone.phonePage(wx,'test',hash,(_,r,sha,done)=>{finish=done});
  page.setData=patch=>Object.assign(page.data,patch);
  page.onLoad();
  try{
    await page.onShow();
    time+=4500;
    await finish({median:-65,timing:{setupMs:300,sampleMs:4200}});
    assert.match(page.data.timing,/核对 0.6[^]*启动 0.3[^]*采样 4.2[^]*提交 0.4[^]*合计 5.5/);
    const timing=page.data.timing;
    await page.tap({currentTarget:{dataset:{action:'confirm'}}});
    assert.equal(page.data.stage,'done');
    assert.equal(page.data.timing,timing);
    page.onHide();
    await page.onShow();
    assert.equal(page.data.timing,'');
  }finally{page.onUnload()}
});
test('手机本地规范化地址、过滤非目标及关闭监听，不连接蓝牙',()=>{
  const salt='salt',expected=phone.fingerprint('AA:BB:CC:DD:EE:12',salt,hash);
  assert.equal(expected,phone.fingerprint('aabbccddee12',salt,hash));
  assert.notEqual(expected,phone.fingerprint('aabbccddee12','other',hash));
  let callback,closed=false;
  const wx={openBluetoothAdapter:o=>o.success(),onBluetoothDeviceFound:f=>{callback=f},
    startBluetoothDevicesDiscovery:o=>o.success(),offBluetoothDeviceFound:f=>assert.equal(f,callback),
    stopBluetoothDevicesDiscovery(){},closeBluetoothAdapter(){closed=true}};
  const stop=phone.listen(wx,{salt,digest:expected},hash,()=>{});
  callback({devices:[{deviceId:'wrong',RSSI:-60},{deviceId:'AA:BB:CC:DD:EE:12',RSSI:-60}]});
  stop();
  assert.ok(closed);
});
test('只有配置目标的连续样本才完成检测，周边强信号不能替代，名称和地址均可匹配',t=>{
  let time=1800000000000;
  t.mock.method(Date,'now',()=>time);
  for(const target of ['DEMO_FRONT01','AA:BB:CC:DD:EE:12']){
    let receive,result;
    const wx={openBluetoothAdapter:o=>o.success(),onBluetoothDeviceFound:f=>{receive=f},
      startBluetoothDevicesDiscovery:o=>o.success(),offBluetoothDeviceFound(){},
      stopBluetoothDevicesDiscovery(){},closeBluetoothAdapter(){}};
    const salt='demo',digest=phone.fingerprint(target,salt,hash);
    const stop=phone.listen(wx,{salt,digest},hash,r=>{result=r});
    try{
      for(let i=0;i<10;i++){
        time+=350;
        receive({devices:[{deviceId:'other',localName:'OTHER_FRONT01',RSSI:-36}]});
      }
      assert.equal(result,undefined);
      for(let i=0;i<10;i++){
        time+=350;
        receive({devices:[{deviceId:'AA:BB:CC:DD:EE:12',localName:'DEMO_FRONT01',RSSI:-65}]});
      }
      assert.equal(result.median,-65);
    }finally{stop()}
  }
});
test('模拟确认丢失响应只提示核对，重复点击和切回页面不会重发',async()=>{
  let attempts=0;
  const wx={cloud:{async callFunction({data}){
    if(data.action==='simulate'){attempts++;throw Error()}
    return {result:{selfVersion:1,stage:'paused'}};
  }}};
  const page=phone.phonePage(wx,'test',hash);
  page.setData=patch=>Object.assign(page.data,patch);
  page.onLoad();
  try{
    await page.onShow();
    page.ticket='mock';
    page.display({stage:'ready',remaining:300000});
    const click={currentTarget:{dataset:{action:'confirm'}}};
    await Promise.all([page.tap(click),page.tap(click)]);
    assert.equal(page.data.stage,'error');
    page.onHide();
    await page.onShow();
    assert.equal(attempts,1);
  }finally{page.onUnload()}
});
test('单手机店主设置、顾客申请、切换授权、复测、点击、老客返回，全程不上传原文或采样',async()=>{
  const {call,tick}=setup();
  let user='owner',finish;
  const messages=[],wx={cloud:{async callFunction({name,data}){
    assert.equal(name,'guest_self');
    messages.push(data);
    return {result:await call(user,data)};
  }}};
  const page=phone.phonePage(wx,'test',hash,(_,r,sha,done)=>{
    assert.equal(r.digest,phone.fingerprint('DEMO_FRONT01',r.salt,sha));
    finish=done;
    return ()=>{};
  });
  page.setData=patch=>Object.assign(page.data,patch);
  const event=action=>({currentTarget:{dataset:{action}}});
  async function swap(role){page.onHide();user=role;await page.onShow()}
  async function pass(){tick(3500);await finish({median:-60,timing:{sampleMs:3500}})}
  page.onLoad();
  try{
    await page.onShow();
    page.targetInput({detail:{value:'DEMO_FRONT01'}});
    await page.manage(event('resume'));
    await swap('visitor');
    await pass();
    await page.tap(event('apply'));
    await swap('owner');
    assert.equal(page.data.member.waiting,true);
    await page.manage(event('approve'));
    await swap('visitor');
    assert.equal(page.data.stage,'scan');
    await pass();
    assert.equal(page.data.stage,'ready');
    await page.tap(event('confirm'));
    assert.equal(page.data.stage,'done');
    await swap('visitor');
    await pass();
    assert.equal(page.data.stage,'ready');
    assert.doesNotMatch(JSON.stringify(messages),/DEMO_FRONT01|median|sampleMs|deviceId|RSSI/i);
    assert.equal(messages.filter(m=>m.action==='simulate').length,1);
  }finally{page.onUnload()}
});
