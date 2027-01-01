import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {runInNewContext} from 'node:vm';
import {createPilot,initialPilot,pilotInspection} from './guest_entry_pilot.mjs';
import {composePilot} from './guest_entry_pilot_page.mjs';
import {credentials,readPilotForm,runOnSite,unusedPilotFilter} from './guest_entry_pilot_host.mjs';
import {pilotConfig} from './guest_entry_pilot.mjs';
import {Readable} from 'node:stream';
import {createInterface} from 'node:readline';
import {readFile} from 'node:fs/promises';
import {cloudSource} from './guest_entry_pilot_build.mjs';
import {pilotDocument} from './guest_entry_runtime/pilot_store.mjs';
import notice from './guest_entry_notice.js';

test('离线组装：云端仅能登记请求，不含设备发令路径；通知原因来自固定词表',async()=>{
  const source=cloudSource(await readFile(new URL('./guest_entry_pilot.mjs',import.meta.url),'utf8'));
  assert.match(source,/refreshSignal/);
  assert.doesNotMatch(source,/dispatch\(|attendedTransport|ttlock|guest_entry_lock|fetch\(/i);
  const e={kind:'not_sent',id:'g1',time:1,revision:12};
  assert.match(notice.guestNotice({...e,reason:'timeout'}),/超时，未发送开锁指令/);
  assert.doesNotMatch(notice.guestNotice({...e,reason:'untrusted'}),/untrusted/);
});

test('复用数据库客户端但不复用旧数据，只允许单场条件更新，写入超时不重试',async()=>{
  const table='guest_pilot_state_v1',id='attended_v5';
  const start=1800000000000,initial={_id:id,rev:2,start};
  const data={rev:3,payload:'{}',binding:'a'.repeat(64)};
  let row={...initial},writes=0,reads=0;
  const store=pilotDocument({async runCommands({MgoCommands:[item]}){
    assert.equal(item.TableName,table);
    const cmd=JSON.parse(item.Command);
    if(item.CommandType==='QUERY'){
      reads++;
      assert.deepEqual(cmd,{find:table,filter:{_id:id},limit:1});
      return {Data:[JSON.stringify([JSON.stringify({...row,start:{$numberLong:String(start)}})])]};
    }
    assert.equal(item.CommandType,'UPDATE');
    assert.deepEqual(cmd,{update:table,updates:[{q:initial,u:{$set:data},upsert:false,multi:false}]});
    writes++;
    const n=row.rev===initial.rev?1:0;
    if(n)row={...row,...data};
    return {Data:[JSON.stringify([{n:{$numberInt:String(n)},ok:1}])]};
  }});
  assert.deepEqual(await store.read(),initial);
  assert.deepEqual(await Promise.all([store.save(initial,data),store.save(initial,data)]),[true,false]);
  assert.equal((await store.read()).rev,3);
  assert.equal(reads,2);
  await assert.rejects(store.save({...initial,_id:'attended_v1'},data));
  await assert.rejects(store.save(initial,{...data,start:0}));
  await assert.rejects(store.save(initial,{...data,rev:1}));
  assert.equal(writes,2);
  const broken=pilotDocument({async runCommands(){writes++;throw Error('private')}});
  await assert.rejects(broken.save(initial,data),/^Error: pilot database operation unconfirmed$/);
  assert.equal(writes,3);
  for(const invalid of [[],[{n:1,ok:0}],[{n:1,writeErrors:[{}]}],[{n:2}],[{n:true}],[{n:1,errmsg:'failed'}]]){
    const bad=pilotDocument({async runCommands(){return {Data:[JSON.stringify(invalid)]}}});
    await assert.rejects(bad.save(initial,data));
  }
});

test('仅轮询网络异常可额外读两次，预留后复核、异常结构及权限问题一次即停',async()=>{
  let calls=0,mode='timeout';
  const store=pilotDocument({async runCommands({MgoCommands:[item]}){
    calls++;
    assert.equal(item.CommandType,'QUERY');
    if(mode==='auth')throw Object.assign(Error(),{code:'PermissionDenied'});
    if(mode==='malformed')return {Data:['[]']};
    if(mode==='timeout'||calls===1)throw Error('offline');
    return {Data:[JSON.stringify([{_id:'attended_v5',start:1,rev:4}])]};
  }});
  await assert.rejects(store.read({poll:true}));
  assert.equal(calls,3);
  calls=0;
  await assert.rejects(store.read());
  assert.equal(calls,1);
  for(mode of ['auth','malformed']){
    calls=0;
    await assert.rejects(store.read({poll:true}));
    assert.equal(calls,1);
  }
  mode='recover';calls=0;
  assert.equal((await store.read({poll:true})).rev,4);
  assert.equal(calls,2);
});

test('本机表单先就绪再交付五项，取消、缺少就绪信号、重复信号均拒绝',async()=>{
  const values=['demo','fake','tester','fixture','12'];
  const line=JSON.stringify(values);
  const read=chunks=>readPilotForm(createInterface({input:Readable.from(chunks),crlfDelay:Infinity}));
  assert.deepEqual(await read(['REA','DY\r\n',line+'\r\n']),values);
  for(const input of ['READY\r\n',line,'READY\nREADY\n','READY\n[]\n',''])
    await assert.rejects(read([input]));
});

test('本机无现场授权不可启动，合成登录只核验锁态，错误绑定终止',async()=>{
  await assert.rejects(runOnSite());
  const pin=createHash('sha256').update('12:000000000001').digest('hex');
  const values=['demo','fake','tester','fixture','12'];
  const read=async route=>({
    'oauth2/token':{access_token:'fake'},
    'v3/lock/detail':{lockId:12,lockMac:'00:00:00:00:00:01'},
    'v3/gateway/listByLock':{list:[{gatewayId:42}]},
    'v3/gateway/detail':{gatewayId:42,gatewayVersion:2,isOnline:1},
    'v3/lock/queryOpenState':{state:0}
  }[route]);
  await assert.rejects(credentials('b'.repeat(64),values.slice(),read));
  const inspect=await credentials(pin,values,read);
  assert.ok(values.every(v=>v===''));
  assert.equal((await inspect()).locked,true);
});

test('仅可从未使用的 v5 零起点开场，不复用原记录或已启动场次',()=>{
  const {config}=setup().deps;
  const start=0;
  const old=pilotConfig(config,start,3600000);
  assert.equal(old.end-start,3600000);
  const row={...initialPilot(old),start};
  assert.equal(unusedPilotFilter(row).binding,row.binding);
  assert.throws(()=>unusedPilotFilter({...row,_id:'attended_v1'}));
  for(const change of [{start:start+1},{rev:1},{payload:JSON.stringify({...JSON.parse(row.payload),receipt:{status:'reserved'}})}])
    assert.throws(()=>unusedPilotFilter({...row,...change}));
  assert.throws(()=>pilotConfig(config,start,3600001));
});

test('第五场拒绝前四场记录与已消耗的恢复入口，旧手机协议不能使用',async()=>{
  const config=pilotConfig(setup().deps.config,0,3600000);
  for(const _id of ['attended_v1','attended_v2','attended_v3','attended_v4']){
    assert.throws(()=>unusedPilotFilter({...initialPilot(config),start:0,_id}));
  }
  await assert.rejects(runOnSite({recover:true,permission:'ATTENDED_RECONNECT_V2'}));
  const src=await readFile(new URL('./guest_entry_pilot_cloud.js',import.meta.url),'utf8');
  assert.match(src,/input.pilotVersion!==6/);
  assert.match(src,/attended_v5/);
  assert.doesNotMatch(src,/attended_v[1234]/);
});

test('新场次第 59 分钟仍可核对，第 60 分钟到点拒发',async()=>{
  const s=setup(3600000);
  s.advance(3590000);
  const args=await s.ready();
  s.advance(2000);
  assert.equal((await s.guest('unlock',args)).stage,'denied');
  assert.equal(s.calls,0);
});

function setup(duration=900000){
  const hash=v=>createHash('sha256').update(v).digest('hex');
  let time=1800000000000;
  const testerBatch='a'.repeat(32);
  const config={start:time,end:time+duration,env:'test',appid:'demo',owner:hash('demo:test:owner'),
    testerBatch,testers:[hash(testerBatch+hash('demo:test:visitor'))],target:hash('12:000000000001')};
  const state={row:initialPilot(config),calls:0,notices:[],advance:ms=>time+=ms};
  const collection=name=>{
    assert.equal(name,'guest_pilot_state_v1');
    return {where(q){
      assert.equal(q._id,'attended_v5');
      return {
        async get(){
          if(state.failReadOnce){state.failReadOnce=false;throw Error('fixture')}
          return {data:[structuredClone(state.row)]};
        },
        async update({data}){
          if(state.conflict||state.row.rev!==q.rev)return {stats:{updated:0}};
          state.row={...state.row,...data};
          if(state.onSave)await state.onSave();
          return {stats:{updated:1}};
        }
      };
    }};
  };
  const device={lockId:12,mac:'00:00:00:00:00:01',clientId:'fixture',accessToken:'fake',
    locked:true,singleG2Online:true};
  const deps={config,now:()=>time,enabled:true,inspect:async()=>device,
    notify:async e=>{state.notices.push(e);return {status:'sent'}},
    request:async()=>{state.calls++;return {status:200,json:async()=>({errcode:0})}}};
  const call=(user,event)=>{
    const cloud={database:()=>({collection}),getWXContext:()=>({APPID:'demo',ENV:'test',OPENID:user})};
    return createPilot({...deps,cloud})(event,{environment:{WX_OPENID:user,WX_APPID:'demo'}});
  };
  const guest=(action,data)=>call('visitor',{action,...data});
  const board=()=>call('owner',{action:'dashboard'});
  async function admin(action,b){
    const {version,members}=b||await board();
    return call('owner',{action,version,id:'g1',request:action==='arm'?members[0]?.armRequest:members[0]?.request});
  }
  async function approve(){
    assert.equal((await admin('resume')).paused,false);
    const {ticket}=await guest('begin');
    state.advance(8000);
    assert.equal((await guest('observe',{ticket,observed:true})).stage,'contact');
    assert.equal((await guest('request',{ticket})).stage,'waiting');
    assert.ok((await admin('approve')).members[0].armRequest);
    return {ticket};
  }
  async function ready(){
    const visit=await approve();
    assert.equal((await admin('arm')).armed,true);
    const {stage,confirm}=await guest('status',visit);
    assert.equal(stage,'ready');
    return {...visit,confirm};
  }
  state.worker=()=>createPilot({...deps,relay:false,worker:true,cloud:{database:()=>({collection})}})();
  return Object.assign(state,{call,guest,board,admin,approve,ready,deps,device});
}

test('顾客切换微信等店主核对，回来重新测信号，必须再次手动确认',async()=>{
  const src=await bundle(),s=setup();
  const {ticket}=await s.approve();
  const g=phone(src,s,'visitor').page,o=phone(src,s,'owner').page;
  await g.send('status',{ticket});
  for(let i=0;i<20;i++){
    s.advance(3000);
    await o.send('dashboard',{},true);
    assert.ok(o.data.members[0].armRequest);
    await g.send('status',{ticket});
    assert.equal(g.data.stage,'onsite');
  }
  g.onHide();
  await flush();
  await o.send('dashboard');
  assert.equal(o.data.members[0].state,'granted');
  assert.ok(o.data.members[0].armRequest);
  assert.equal((await s.admin('arm')).armed,true);
  g.targetInput({detail:{value:'fixture'}});
  g.onShow();
  await flush();
  assert.equal(g.data.stage,'ready');
  await g.unlockOnce();
  assert.equal(g.data.stage,'rescan');
  await flush();await flush();
  assert.equal(g.data.stage,'ready');
  assert.equal(s.calls,0);
});

test('同一测试账号重启后不带旧票据，重新输入目标并复测，手动确认前无开锁',async()=>{
  const src=await bundle(),s=setup();
  const original=await s.ready();
  assert.equal((await s.call('other',{action:'mine'})).stage,'denied');
  const guest=phone(src,s,'visitor'),g=guest.page;
  await g.guest();
  assert.equal(g.data.stage,'ready');
  assert.equal(g.data.needsScan,true);
  assert.equal(g.data.configured,false);
  assert.equal(g.ticket,original.ticket);
  await g.unlockOnce();
  assert.match(g.data.hint,/目标/);
  g.targetInput({detail:{value:'fixture'}});
  await g.unlockOnce();
  assert.equal(g.data.stage,'rescan');
  await flush();await flush();
  assert.equal(s.calls,0);
  await guest.click(true);
  assert.equal(s.calls,1);
});

test('返回时旧挑战失效，不延长期限，其他人、撤权及已提交不能重新恢复',async()=>{
  const s=setup(),args=await s.ready();
  const {challenge}=await s.guest('refreshSignal',args);
  s.advance(3500);
  const resumed=await s.guest('mine');
  assert.equal(resumed.signalRemaining,0);
  assert.equal(resumed.remaining,296500);
  assert.equal((await s.guest('signalReady',{...args,challenge,observed:true})).stage,'expired');
  assert.equal((await s.guest('unlock',args)).stage,'rescan');
  assert.equal(s.calls,0);
  await s.admin('revoke');
  assert.equal((await s.guest('mine')).stage,'guest');
  const next=setup();
  await next.ready();
  next.advance(300000);
  assert.equal((await next.guest('mine')).stage,'recheck');
  const finished=setup();
  finished.row.start=finished.deps.config.start;
  finished.deps.relay=true;
  await finished.guest('unlock',await finished.ready());
  assert.equal((await finished.guest('mine')).stage,'finished');
});

test('第五场从顾客确认入队计时，平台响应不计入飞书通知时间',async()=>{
  const s=setup();
  s.row.start=s.deps.config.start;
  s.deps.relay=true;
  const args=await s.ready();
  assert.equal((await s.guest('unlock',args)).stage,'pending');
  s.advance(100);
  s.deps.inspect=async()=>{s.advance(800);return s.device};
  s.onSave=()=>s.advance(120);
  s.deps.request=async()=>{s.calls++;s.advance(480);return {status:200,json:async()=>({errcode:0})}};
  s.deps.notify=async()=>{s.advance(1500);return {status:'sent'}};
  const result=await s.worker();
  assert.equal(result.stage,'unlocked');
  assert.equal(s.calls,1);
  assert.equal(result.timings.dispatchMs,1020);
  assert.equal(result.timings.responseMs,1500);
  assert.equal((await s.worker()).stage,'inactive');
});

test('独立云端只登记一次，现场双实例抢占且只有原顾客可查看回执',async()=>{
  const s=setup();
  s.row.start=s.deps.config.start;
  s.deps.relay=true;
  const args=await s.ready();
  const pending=await s.guest('unlock',args);
  assert.equal(pending.stage,'pending');
  assert.equal(s.calls,0);
  assert.equal((await s.guest('unlock',args)).stage,'finished');
  assert.equal((await s.guest('status',args)).stage,'finished');
  assert.equal((await s.board()).receipt,'queued');
  const query={ticket:pending.ticket};
  assert.equal((await s.guest('status',query)).stage,'pending');
  await Promise.all([s.worker(),s.worker()]);
  assert.equal(s.calls,1);
  assert.deepEqual(s.notices.map(e=>e.kind),['unlocked']);
  assert.equal((await s.guest('status',query)).stage,'unlocked');
  assert.equal((await s.worker()).stage,'inactive');
});

test('现场预留后的最终回读若已超过有效期，不允许迟到的指令或补发',async()=>{
  const s=setup();
  s.row.start=s.deps.config.start;
  s.deps.relay=true;
  const {ticket}=await s.guest('unlock',await s.ready());
  s.onSave=()=>s.advance(15001);
  const result=await s.worker();
  assert.equal(result.stage,'not_sent');
  assert.equal(result.timings.claimMs,15001);
  assert.equal((await s.board()).receipt,'not_sent');
  assert.match((await s.guest('status',{ticket})).reason,/超时/);
  assert.deepEqual(s.notices.map(e=>e.kind),['not_sent']);
  assert.equal((await s.worker()).stage,'inactive');
  assert.equal(s.calls,0);
});

test('第 296 秒复查，299 秒确认，执行窗口以提交为起点且原操作期不延长',async()=>{
  const s=setup();
  s.row.start=s.deps.config.start;
  s.deps.relay=true;
  const args=await s.ready();
  assert.equal((await s.guest('status',args)).remaining,300000);
  s.advance(296000);
  const check=await s.guest('unlock',args);
  assert.equal(check.stage,'rescan');
  const answer={...args,challenge:check.challenge,observed:true};
  assert.equal((await s.guest('signalReady',answer)).stage,'expired');
  s.advance(3000);
  assert.equal((await s.guest('signalReady',answer)).remaining,1000);
  assert.equal((await s.guest('signalReady',answer)).stage,'expired');
  assert.equal((await s.guest('unlock',args)).stage,'pending');
  s.advance(5000);
  assert.equal((await s.worker()).stage,'unlocked');
  assert.equal(s.calls,1);
});

test('第 300 秒即使信号刚复核通过也不能再确认',async()=>{
  const s=setup(),args=await s.ready();
  s.advance(296000);
  const {challenge}=await s.guest('refreshSignal',args);
  s.advance(3000);
  assert.equal((await s.guest('signalReady',{...args,challenge,observed:true})).stage,'ready');
  s.advance(1000);
  assert.ok(['expired','recheck'].includes((await s.guest('unlock',args)).stage));
  assert.equal(s.calls,0);
});

test('预检失败、预留后读取异常或撤权均记录未发送，不覆盖撤权或重试',async()=>{
  for(const reason of ['precheck','read','changed']) {
    const s=setup();
    s.row.start=s.deps.config.start;
    s.deps.relay=true;
    const {ticket}=await s.guest('unlock',await s.ready());
    if(reason==='precheck')s.device.locked=false;
    else s.onSave=async()=>{
      s.onSave=null;
      if(reason==='changed')await s.admin('block');
      else s.failReadOnce=true;
    };
    const result=await s.worker();
    assert.equal(result.stage,'not_sent');
    assert.equal(result.reason,reason);
    assert.equal((await s.guest('status',{ticket})).stage,'not_sent');
    assert.equal((await s.board()).notification,'sent');
    if(reason==='changed')assert.equal((await s.board()).members[0].state,'blocked');
    assert.equal((await s.worker()).stage,'inactive');
    assert.equal(s.calls,0);
    assert.deepEqual(s.notices.map(e=>e.kind),['not_sent']);
  }
});

test('未开始、场次不匹配、已撤权或延迟到达的指令不可执行',async()=>{
  for(const op of ['pause','block','revoke','expired','mismatch']){
    const s=setup();
    s.deps.relay=true;
    assert.equal((await s.board()).stage,'denied');
    s.row.start=s.deps.config.start;
    assert.equal((await s.worker()).stage,'inactive');
    await s.guest('unlock',await s.ready());
    if(op==='expired')s.advance(15000);
    else if(op==='mismatch')s.row.start++;
    else await s.admin(op);
    if(op==='mismatch')await assert.rejects(s.worker());
    else assert.notEqual((await s.worker()).stage,'unlocked');
    assert.equal(s.calls,0);
  }
});

test('缺配置、停用、非名单、身份混用、演练动作和伪造目标全部拦截',async()=>{
  const s=setup();
  assert.equal((await s.guest('begin')).stage,'paused');
  for(const [who,action] of [['intruder','begin'],['visitor','arm'],['owner','unlock'],['visitor','simulate']])
    assert.equal((await s.call(who,{action})).stage,'denied');
  const visit=await s.approve();
  assert.equal((await s.guest('status',visit)).stage,'onsite');
  assert.equal((await s.guest('unlock',visit)).stage,'expired');
  assert.equal((await s.guest('unlock',{...visit,lockId:12})).stage,'denied');
  delete s.deps.enabled;
  assert.equal((await s.board()).stage,'denied');
  s.deps.enabled=true;
  s.row.payload='{}';
  assert.equal((await s.board()).stage,'denied');
  assert.equal(s.calls,0);
});

test('发前核对指定锁、唯一在线 G2 及已锁状态，平台故障一律不发送',async()=>{
  for(const override of [null, {lockId:14},{list:[]},{list:[{},{}]},{gatewayId:99},
                         {gatewayVersion:1},{isOnline:0},{state:1},{errcode:-1}]) {
    const s=setup(),visit=await s.ready();
    s.deps.inspect=pilotInspection({lockId:12,credential:async()=>s.device,read:async route=>{
      const data={
        'v3/lock/detail':{lockId:12,lockMac:s.device.mac},
        'v3/gateway/listByLock':{list:[{gatewayId:42}]},
        'v3/gateway/detail':{gatewayId:42,gatewayVersion:2,isOnline:1},
        'v3/lock/queryOpenState':{state:0}
      }[route];
      return {...data,...override};
    }});
    assert.equal((await s.guest('unlock',visit)).stage,override?'unavailable':'unlocked');
    assert.equal(s.calls,override?0:1);
  }
});

test('双实例并发只发一次，设备成功后不回放成功页或再次解锁',async()=>{
  const s=setup(),args=await s.ready();
  assert.equal((await s.guest('unlock',{...args,confirm:'fake'})).stage,'expired');
  const results=await Promise.all([s.guest('unlock',args),s.guest('unlock',args)]);
  assert.equal(results.filter(r=>r.stage==='unlocked').length,1);
  assert.equal((await s.board()).receipt,'unlocked');
  assert.equal((await s.guest('unlock',args)).stage,'finished');
  assert.equal(s.calls,1);
  assert.deepEqual(s.notices.map(e=>e.kind),['resume','request','approve','unlocked']);
  for(const v of [args.confirm,args.ticket,'visitor','fixture','fake'])assert(!s.row.payload.includes(v));
});

test('过期、停用、撤权、黑名单、抢占失败、错锁、网关异常和未锁均不发送',async()=>{
  for(const change of [s=>s.advance(15000),s=>s.advance(900000),s=>s.admin('pause'),
    s=>s.admin('block'),s=>s.admin('revoke'),s=>s.conflict=true,s=>s.device.lockId=13,
    s=>s.device.singleG2Online=false,s=>s.device.locked=false,s=>s.guest('begin'),
    s=>s.deps.inspect=async()=>{s.advance(15000);return s.device},
    s=>s.onSave=async()=>{s.onSave=null;await s.admin('pause')}]){
    const s=setup(),args=await s.ready();
    await change(s);
    await s.guest('unlock',args);
    assert.equal(s.calls,0,String(change));
  }
});

test('超时不重试，通知失败和设备状态分别记录；回写不丢同时发生的拉黑',async()=>{
  for(const status of ['unlocked','failed','uncertain']){
    const s=setup(),args=await s.ready();
    s.deps.notify=async()=>{throw Error()};
    s.deps.request=async()=>{
      s.calls++;
      await s.admin('block');
      if(status==='uncertain')throw Error();
      return {status:200,json:async()=>({errcode:status==='failed'?-1:0})};
    };
    const r=await s.guest('unlock',args);
    assert.equal(r.stage,status);
    assert.equal(r.noticeFailed,true);
    const b=await s.board();
    assert.equal(b.members[0].state,'blocked');
    assert.equal(b.receipt,status);
    assert.equal(b.notification,'failed');
    await s.guest('unlock',args);
    assert.equal(s.calls,1);
  }
});

async function bundle() {
  const files=new Map([['mini/app.js','App({})'],['mini/source.js','test'],['mini/owner.png','dummy'],
    ['mini/app.json','{"pages":["pages/home"]}'],['mini/pages/home.wxml','<template is="guideEntry"/>']]);
  const out=await composePilot(files,'test');
  const src=out.get('mini/pages/door/entry.js');
  assert.match(out.get('mini/pages/door/entry.wxml'),/真实开锁一次/);
  assert.match(out.get('mini/pages/door/entry.wxml'),/{{scanTiming}}/);
  assert.doesNotMatch(src,/ttlock|guest_trial|clientSecret|accessToken|requestPayment|createBLEConnection/i);
  assert.equal(files.size,5);
  return src;
}

const flush=()=>new Promise(r=>setImmediate(r));
function phone(src,s,user,scanResult={median:-65}){
    let page,modal;
    const wx={showModal:m=>modal=m,cloud:{init(){},async callFunction({name,data}){
      assert.equal(name,'guest_pilot');
      assert.equal(data.pilotVersion,6);
      assert.doesNotMatch(JSON.stringify(data),/sampleMs|setupMs|scanTiming|scanNetwork|median/);
      return {result:await s.call(user,data)};
    }}};
    runInNewContext(src,{wx,Page:p=>page=p,require:()=>({
      parseTarget:v=>v,
      scanForEntry(api,target,cb){setImmediate(()=>{s.advance(3000);cb(scanResult)});return ()=>{}}
    }),getApp:()=>({trialEnv:'test'}),
      setTimeout(){},clearTimeout(){},setInterval(){},clearInterval(){}});
    page.setData=patch=>Object.assign(page.data,patch);
    page.onLoad();
    return {page,click:async confirm=>{modal.success({confirm});await flush()}};
}

test('蓝牙首测和复查在手机显示分段耗时，不上传耗时或原始读数',async()=>{
  const src=await bundle();
  for(const recheck of [false,true]){
    const s=setup(),g=phone(src,s,'visitor',{median:-62,timing:{setupMs:200,sampleMs:3500}}).page;
    g.targetInput({detail:{value:'fixture'}});
    if(recheck){
      const args=await s.ready();
      s.advance(13000);
      await g.send('status',{ticket:args.ticket});
      await g.unlockOnce();
    }else{
      await s.admin('resume');
      g.begin();
    }
    await flush();await flush();
    assert.ok(g.data.scanTiming.startsWith(recheck?'复查':'初测'));
    assert.match(g.data.scanTiming,/启动 0.2 秒 · 采样 3.5 秒 · 云端往返 [0-9.]+ 秒/);
    assert.equal(s.calls,0);
  }
});

test('蓝牙未启动时首测和复查显示具体失败阶段，不开锁',async()=>{
  const src=await bundle(),error='启动蓝牙扫描失败（10001）。请检查手机蓝牙。';
  for(const recheck of [false,true]){
    const s=setup(),g=phone(src,s,'visitor',{error}).page;
    g.targetInput({detail:{value:'fixture'}});
    if(recheck){
      const args=await s.ready();
      s.advance(13000);
      await g.send('status',{ticket:args.ticket});
      await g.unlockOnce();
    }else{
      await s.admin('resume');
      g.begin();
    }
    await flush();await flush();
    assert.ok(g.data.hint.includes(error));
    assert.equal(s.calls,0);
  }
});

test('商城测试页独立路由，店主与顾客各自取消或确认，过期弹窗无效',async()=>{
  const src=await bundle();
  const s=setup();
  const guest=phone(src,s,'visitor'), owner=phone(src,s,'owner');
  const args=await s.approve();
  await guest.page.send('status',args);
  assert.equal(guest.page.data.stage,'onsite');
  await owner.page.send('dashboard');
  const arm=()=>owner.page.manage({currentTarget:{dataset:{id:'g1',action:'arm',
    request:owner.page.data.members[0].armRequest}}});
  arm();await owner.click(false);
  assert.equal((await s.board()).armed,false);
  arm();await owner.click(true);
  await guest.page.send('status',args);
  assert.equal(guest.page.data.stage,'ready');
  guest.page.unlockOnce();await guest.click(false);
  assert.equal(s.calls,0);
  guest.page.unlockOnce();guest.page.onHide();await guest.click(true);
  assert.equal(s.calls,0);
});

test('间隔超出信号时效时自动再测，复查不代替手动确认',async()=>{
  const src=await bundle(),s=setup(),guest=phone(src,s,'visitor');
  const g=guest.page,args=await s.ready();
  g.targetInput({detail:{value:'fixture'}});
  s.advance(13000);
  await g.send('status',{ticket:args.ticket});
  await g.unlockOnce();
  assert.equal(g.data.stage,'rescan');
  await flush();await flush();
  assert.equal(g.data.stage,'ready');
  assert.equal(s.calls,0);
  await guest.click(true);
  assert.equal(s.calls,1);
});

test('复查中切走，迟到的采样结果不能确认；已提交后返回只读取回执',async()=>{
  const src=await bundle();
  for(const submitted of [false,true]){
    const s=setup();
    s.row.start=s.deps.config.start;
    s.deps.relay=true;
    const guest=phone(src,s,'visitor'),g=guest.page,args=await s.ready();
    g.targetInput({detail:{value:'fixture'}});
    if(!submitted)s.advance(13000);
    await g.send('status',{ticket:args.ticket});
    await g.unlockOnce();
    if(submitted)await guest.click(true);
    assert.equal(g.data.stage,submitted?'pending':'rescan');
    g.onHide();
    await flush();
    assert.equal((await s.worker()).stage,submitted?'unlocked':'inactive');
    g.onShow();
    await flush();
    assert.equal(g.data.stage,submitted?'unlocked':'recheck');
    assert.equal(s.calls,submitted?1:0);
  }
});

test('未发令提示在飞书等待期只刷新回执，发送完成后不再误报失败',async()=>{
  const s=setup();
  s.row.start=s.deps.config.start;
  s.deps.relay=true;
  const {ticket}=await s.guest('unlock',await s.ready());
  s.deps.inspect=async()=>null;
  let during;
  s.deps.notify=async()=>{during=await s.guest('status',{ticket});return {status:'sent'}};
  await s.worker();
  assert.equal(during.stage,'not_sent');
  assert.equal(during.noticePending,true);
  assert.equal(during.noticeFailed,undefined);
  assert.equal(during.ticket,ticket);
  const result=await s.guest('status',{ticket});
  assert.equal(result.noticePending,undefined);
  assert.equal(result.noticeFailed,false);
  assert.equal(s.calls,0);
});

test('云端提交时间领先本机 87 毫秒，先等到原起点，异常偏差或超时不发令',async()=>{
  for(const mode of ['normal','large','timeout','stalled','revoked']){
    const s=setup();
    s.row.start=s.deps.config.start;
    s.deps.relay=true;
    const args=await s.ready();
    await s.guest('unlock',args);
    s.advance(mode==='large'?-2000:-87);
    let waits=0;
    s.deps.waitForClock=async ms=>{
      waits++;
      assert.ok(ms>=87&&ms<=120);
      if(mode!=='stalled')s.advance(mode==='timeout'?15100:ms);
      if(mode==='revoked')await s.admin('revoke');
    };
    const result=await s.worker();
    assert.equal(result.stage,mode==='normal'?'unlocked':'not_sent');
    assert.equal(waits,mode==='large'?0:1);
    assert.equal(s.calls,mode==='normal'?1:0);
    if(mode==='large'||mode==='stalled')assert.equal(result.reason,'clock');
    if(mode==='timeout')assert.equal(result.reason,'timeout');
    assert.equal((await s.worker()).stage,'inactive');
  }
});

test('慢网络：预检结束时已过发令期限，不占用设备，不自动重试',async()=>{
  const s=setup();
  s.row.start=s.deps.config.start;
  s.deps.relay=true;
  s.deps.inspect=async()=>{s.advance(11000);return s.device};
  const {ticket}=await s.guest('unlock',await s.ready());
  s.advance(4000);
  const result=await s.worker();
  assert.deepEqual(result.timings,{queueMs:4000,inspectMs:11000});
  assert.equal(result.reason,'timeout');
  assert.equal((await s.worker()).stage,'inactive');
  assert.equal((await s.guest('status',{ticket})).stage,'not_sent');
  assert.equal(s.calls,0);
});

test('完整双端路径：检测、申请、授权、当面核对、手动确认、设备回执及通知故障',async()=>{
  const src=await bundle(),s=setup();
  const owner=phone(src,s,'owner'),guest=phone(src,s,'visitor');
  const g=guest.page,o=owner.page;
  async function manage(action){
    await o.send('dashboard');
    const item=o.data.members[0]||{};
    const request=action==='arm'?item.armRequest:item.request;
    o.manage({currentTarget:{dataset:{action,request,id:item.id}}});
    await owner.click(true);
  }
  await manage('resume');
  await g.guest();
  g.targetInput({detail:{value:'fixture'}});
  g.begin();
  await flush();await flush();
  assert.equal(g.data.stage,'contact');
  g.next({currentTarget:{dataset:{action:'request'}}});
  await flush();
  assert.equal(g.data.stage,'waiting');
  await manage('approve');
  await g.send('status',{ticket:g.ticket});
  assert.equal(g.data.stage,'onsite');
  await manage('arm');
  await g.send('status',{ticket:g.ticket});
  assert.equal(g.data.stage,'ready');
  assert.equal(s.calls,0);
  s.deps.notify=async()=>{throw Error()};
  g.unlockOnce();await guest.click(true);
  assert.equal(g.data.stage,'unlocked');
  assert.match(g.data.hint,/飞书/);
  await o.send('dashboard');
  assert.match(o.data.receipt,/已解锁/);
  assert.match(o.data.noticeWarning,/飞书/);
  assert.equal(s.calls,1);
});
