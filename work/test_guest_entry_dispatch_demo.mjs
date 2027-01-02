import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {demoPackage,phonePackage} from './guest_entry_dispatch_demo_build.mjs';
import {database} from './test_guest_entry_access_db.mjs';
import {initialRow} from './guest_entry_access.js';
import {page} from './guest_entry_dispatch_demo_phone.js';

const files=await demoPackage();
const root=await mkdtemp(join(tmpdir(),'guest_dispatch_test_'));
for(const [name,text] of files)await writeFile(join(root,name),text,{flag:'wx'});
const {demo}=await import(pathToFileURL(join(root,'guest_entry_dispatch_demo.mjs')));
const hash=s=>createHash('sha256').update(s).digest('hex');
const batch='cd'.repeat(16);
const config={preview:true,env:'offline',appid:'local',secret:'42'.repeat(32),batch,
  owner:hash('local:offline:shop'),tester:hash(batch+hash('local:offline:visitor'))};
function fixture(){
  const db=database(initialRow(config));
  const f={db,time:1800000000000};
  const isolate=source=>({...source,collection:name=>{
    assert.equal(name,'guest_dispatch_v1');return source.collection('guest_access_v1');
  }});
  const sdk=opts=>{
    const real=db.sdk(opts);
    return {...isolate(real),startTransaction:async()=>isolate(await real.startTransaction())};
  };
  const call=(user,action,fields={})=>{
    const cloud={database:sdk,getWXContext:()=>({APPID:'local',ENV:'offline',OPENID:user})};
    return demo({cloud,config,clock:()=>f.time})({demoVersion:1,action,...fields},
      {environment:{WX_APPID:'local',WX_OPENID:user}});
  };
  f.owner=(action,fields)=>call('shop',action,fields);
  f.guest=(action,fields)=>call('visitor',action,fields);
  f.call=call;
  f.setup=async()=>{
    assert.equal((await f.owner('resume',{version:0})).stage,'enabled');
    assert.equal((await f.guest('request',{version:0})).stage,'waiting');
    assert.equal((await f.owner('approve',{version:2})).stage,'saved');
    assert.equal((await f.owner('confirm',{version:3})).stage,'ready');
    f.ticket=(await f.guest('begin')).ticket;assert.ok(f.ticket);
    f.time+=3500;return f;
  };
  return f;
}
test('exact isolated package has no network senders, device or production collection',()=>{
  assert.equal(files.size,7);
  assert.doesNotMatch([...files.values()].join(''),/guest_access_v1|ttlock|fetch\(|guest_entry_lock|feishu\.cn|accessToken|lockId|https?:/i);
  assert.match(files.get('index.js'),/preview:true/);
});
test('only approved platform identities, no owner substitution, no restart',async()=>{
  const f=fixture();
  assert.equal((await f.call('other','view')).stage,'denied');
  assert.equal((await f.guest('resume',{owner:true,version:0})).stage,'denied');
  assert.equal((await f.owner('begin')).stage,'denied');
  assert.equal((await f.owner('view')).stage,'paused');
  await f.setup();
  assert.equal((await f.owner('pause')).stage,'paused');
  assert.equal((await f.guest('finish',{ticket:f.ticket})).stage,'paused');
  assert.equal((await f.owner('resume',{version:4})).stage,'denied');
});
test('duplicate completion produces only one simulated event and one private preview',async()=>{
  const f=await fixture().setup();
  const finish=()=>f.guest('finish',{ticket:f.ticket});
  assert.equal((await f.guest('view')).stage,'sampling');
  const replies=await Promise.all([finish(),finish()]);
  assert.equal(replies.filter(x=>x.stage==='simulated').length,1);
  assert.equal((await finish()).stage,'inactive');
  assert.equal((await f.guest('view')).stage,'simulated');
  assert.equal((await f.owner('view')).preview,true);
  const notices=f.db.rows().filter(x=>x.type==='preview');
  assert.equal(notices.length,1);assert.match(notices[0].text,/无锁演练.*|模拟开门成功/);
  assert.ok(!JSON.stringify(f.db.rows()).includes(f.ticket));
  assert.equal((await f.owner('revoke',{version:3})).stage,'saved');
  assert.equal((await f.guest('view')).stage,'closed');
  assert.equal((await f.owner('pause')).stage,'paused');
});
test('revocation, expiry and pause during sampling prevent simulated success',async()=>{
  for(const action of ['revoke','pause','expire']){
    const f=await fixture().setup();
    if(action==='expire')f.time+=15000;else await f.owner(action,{version:3});
    assert.notEqual((await f.guest('finish',{ticket:f.ticket})).stage,'simulated');
    assert.equal(f.db.rows().some(r=>r.type==='preview'),false);
  }
});

test('phone preview is isolated, has no device permissions and calls only the demo',async()=>{
  const pkg=await phonePackage({appid:'wx'+'a'.repeat(16),env:'xingban-pet-'+'a'.repeat(17)});
  assert.equal(pkg.size,7);
  assert.doesNotMatch([...pkg.values()].join(''),/guest_access|ttlock|wx\.request|bluetooth|location|\.database\(/i);
  const app=JSON.parse(pkg.get('mini/app.json'));assert.deepEqual(app.pages,['demo']);
});

function phone(f,role){
  const calls=[];
  const wx={showModal:async()=>({confirm:true}),cloud:{async callFunction({name,data}){
    assert.equal(name,'guest_dispatch');
    calls.push(data.action);
    return {result:await f[role](data.action,data)};
  }}};
  const p=page(wx,'offline');
  p.calls=calls;p.setData=patch=>Object.assign(p.data,patch);
  p.onLoad();return p;
}
test('owner and visitor switch accounts, double tap completes once and pausing closes both views',async()=>{
  const f=fixture(),a=phone(f,'owner'),b=phone(f,'guest');
  await a.onShow();assert.equal(a.data.button,'开启演练');await a.tap();a.onHide();
  await b.onShow();await b.tap();assert.equal(b.data.title,'等待店主核对');b.onHide();
  await a.onShow();await a.tap();assert.equal(a.data.button,'确认模拟核对');
  await a.tap();a.onHide();
  await b.onShow();assert.equal(b.data.button,'模拟开门');
  const done=Promise.all([b.tap(),b.tap()]);
  await new Promise(resolve=>setImmediate(resolve));f.time+=3400;
  await done;assert.equal(b.data.title,'模拟进店成功');
  for(const action of ['begin','finish'])assert.equal(b.calls.filter(x=>x===action).length,1);
  b.onHide();await a.onShow();assert.match(a.data.hint,/已生成通知预览/);
  await a.revoke();await a.pause();assert.equal(a.data.active,false);
  await b.onShow();assert.equal(b.data.title,'演练已暂停');assert.equal(b.data.button,'');
});
test('backgrounding during the delay does not finish on behalf of the guest',async()=>{
  const f=fixture();await f.setup();
  const b=phone(f,'guest');await b.onShow();
  assert.equal(b.data.button,'');
  assert.deepEqual(b.calls,['view']);
  const g=fixture();await g.owner('resume',{version:0});await g.guest('request',{version:0});
  await g.owner('approve',{version:2});await g.owner('confirm',{version:3});
  const c=phone(g,'guest');await c.onShow();
  const pending=c.tap();await new Promise(resolve=>setImmediate(resolve));
  c.onHide();await pending;assert.ok(!c.calls.includes('finish'));
});
