import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import {database} from './test_guest_entry_access_db.mjs';
import {initialRow} from './guest_entry_access.js';
import {businessDispatch,businessNotice,businessPhone} from './guest_entry_business_build.mjs';

const hash=x=>createHash('sha256').update(x).digest('hex');
const appid='wx'+'a'.repeat(16),env='xingban-pet-'+'a'.repeat(17),batch='aa'.repeat(16);
const userHash=user=>hash([appid,env,user].join(':'));
const cfg={appid,env,batch,owner:userHash('owner'),preview:true,tester:hash(batch+userHash('guest')),secret:'bb'.repeat(32)};
const app='cli_test',recipient='ou_test';
const settings={DEMO_APP:appid,DEMO_ENV:env,DEMO_BATCH:batch,DEMO_OWNER:cfg.owner,DEMO_TESTER:cfg.tester,
  DEMO_SECRET:cfg.secret,NOTICE_APP:app,NOTICE_OWNER:recipient,NOTICE_ENV:env,NOTICE_SECRET:'fake',
  NOTICE_PIN:hash(JSON.stringify([app,recipient]))};
async function compile(files){
  const root=await mkdtemp(join(tmpdir(),'guest_dispatch_test_'));
  for(const [name,text] of files)await writeFile(join(root,name),text,{flag:'wx'});
  const src=files.get('index.js').replaceAll("import('./","import('"+pathToFileURL(root).href+"/");
  const run=new Function('require','exports','process','globalThis',src);
  return (cloud,fetch)=>{
    const out={};
    run(name=>{assert.equal(name,'wx-server-sdk');return cloud},out,{env:settings},{fetch});
    return out.main;
  };
}
const dispatcher=await compile(await businessDispatch()),notifier=await compile(await businessNotice());
const proof='ab'.repeat(32);
function fixture(){
  const initial=initialRow(cfg);
  const db=database({...initial,_id:'b2_access_control'});
  const wrap=source=>({...source,collection:name=>{
    assert.equal(name,'guest_dispatch_v1');
    return source.collection('guest_access_v1');
  }});
  const sdk=opts=>{
    const real=db.sdk(opts);
    return {...wrap(real),startTransaction:async()=>wrap(await real.startTransaction())};
  };
  const f={messages:[],events:[],db,reply:{code:0,data:{message_id:'fake'}}};
  const request=async(url,init)=>{
    if(url.endsWith('/internal'))return {status:200,json:async()=>({code:0,expire:7200,tenant_access_token:'mock'})};
    f.messages.push(JSON.parse(init.body));return {status:200,json:async()=>f.reply};
  };
  f.receive=notifier({database:sdk,init(){}},request);
  function caller(user){
    const cloud={database:sdk,init(){},getWXContext:()=>({APPID:appid,ENV:env,OPENID:user}),
      async callFunction({name,data}){
        assert.equal(name,'guest_notice');f.events.push(data);
        if(f.offline)throw Error();
        return {result:await f.receive(data)};
      }};
    const handler=dispatcher(cloud);
    return (action,opts={})=>handler({action,demoVersion:2,...opts},{environment:{WX_APPID:appid,WX_OPENID:user}});
  }
  f.owner=caller('owner');f.guest=caller('guest');f.stranger=caller('stranger');
  f.fault=async()=>{
    const source=await sdk({throwOnNotFound:false}).startTransaction();
    await source.collection('guest_dispatch_v1').add({data:{_id:'b2_fault',scope:initial.scope,
      type:'fault',start:Date.now(),stage:'pending',proof:hash(proof)}});
    await source.commit();
  };
  return f;
}

test('packages isolate records, disable previous clients and exclude real device code',async()=>{
  const phone=await businessPhone(cfg);
  assert.match(phone.get('mini/demo.wxml'),/无锁联调 02/);
  assert.match(phone.get('mini/demo.js'),/,2\)/);
  const f=fixture();
  assert.equal((await f.receive({action:'check'})).status,'ready02');
  assert.equal((await f.receive({action:'directSmoke',proof})).status,'inactive');
  assert.equal((await f.guest('view',{demoVersion:1})).stage,'denied');
  assert.equal((await f.stranger('view')).stage,'denied');
  assert.equal((await f.guest('fault02',{proof})).stage,'inactive');
  assert.equal(f.messages.length,0);
});
test('cloud fault race, frozen after late reply, failed delivery path and just one real alert',async()=>{
  const f=fixture();await f.fault();
  const call=()=>f.owner('fault02',{proof});
  const results=await Promise.all([call(),call()]);
  assert.equal(results.filter(r=>r.stage==='frozen').length,1,JSON.stringify({results,steps:f.events.map(e=>e.action),rows:f.db.rows().map(r=>[r.type,r.stage,r.rejected])}));
  assert.equal((await call()).stage,'inactive');
  const row=f.db.rows().find(r=>r.type==='fault');
  assert.deepEqual([row.attempts,row.stage,row.outcome,row.delivery],[1,'frozen','timeout','failed']);
  assert.equal(f.messages.length,1);assert.match(f.messages[0].content,/模拟超时告警/);
  assert.equal(f.db.rows().find(r=>r.type==='control').version,0);
});
test('two identities trigger three distinct private messages only on verified events',async()=>{
  const f=fixture();
  assert.equal((await f.owner('resume',{version:0})).stage,'enabled');
  const req=()=>f.guest('request',{version:0,kind:'revoke',text:'bad',openId:'other'});
  await Promise.all([req(),req()]);
  assert.equal((await f.owner('view')).stage,'waiting');
  assert.equal(f.messages.length,1);
  assert.equal((await f.owner('approve',{version:2})).stage,'saved');
  await f.owner('confirm',{version:3});
  const {ticket}=await f.guest('begin');
  await new Promise(resolve=>setTimeout(resolve,3100));
  const finish=()=>f.guest('finish',{ticket});
  await Promise.all([finish(),finish()]);
  assert.equal((await f.owner('view')).notice,'sent');
  assert.equal((await f.owner('revoke',{version:3})).stage,'saved');
  assert.equal((await f.owner('pause')).stage,'paused');
  assert.equal(f.messages.length,3);assert.equal(new Set(f.messages.map(x=>x.uuid)).size,3);
  for(const [i,phrase] of ['申请进店','模拟进店成功','已撤销'].entries()){
    const msg=f.messages[i];assert.equal(msg.receive_id,recipient);
    assert.ok(msg.content.includes(phrase)&&msg.content.includes('无锁演练')&&!msg.content.includes('bad'));
    assert.equal((await f.receive(f.events[i])).status,'inactive');
  }
  assert.ok(f.db.rows().every(r=>r._id.startsWith('b2_')));
  assert.equal(f.messages.length,3);
});
test('message errors and stale claims never roll back a request or route a duplicate',async()=>{
  for(const offline of [true,false]){
    const f=fixture();f.offline=offline;f.reply={code:123};
    await f.owner('resume',{version:0});await f.guest('request',{version:0});
    assert.equal((await f.guest('view')).stage,'waiting');
    const row=f.db.rows().find(r=>r.type==='outbox');
    assert.equal(row.status,offline?'pending':'failed');
    await f.owner('approve',{version:2});
    assert.equal((await f.receive(f.events[0])).status,'inactive');
    assert.equal(f.messages.length,offline?0:1);
  }
});
test('missing proof, wrong action and racing deliveries cannot cause an extra private message',async()=>{
  const f=fixture();f.offline=true;
  await f.owner('resume',{version:0});await f.guest('request',{version:0});
  const event=f.events[0];
  for(const change of [{proof:'de'.repeat(32)},{kind:'revoke'},{action:'directSmoke'}]){
    assert.equal((await f.receive({...event,...change})).status,'inactive');
  }
  assert.equal(f.messages.length,0);
  await Promise.all([f.receive(event),f.receive(event)]);
  assert.equal(f.messages.length,1);
  assert.equal(f.db.rows().find(r=>r.type==='outbox').status,'sent');
});
test('ambiguous Feishu receipt cannot trigger a new message or another application',async()=>{
  const f=fixture();f.reply={code:0};
  await f.owner('resume',{version:0});await f.guest('request',{version:0});
  assert.equal(f.db.rows().find(r=>r.type==='outbox').status,'unknown');
  assert.equal((await f.receive(f.events[0])).status,'inactive');
  assert.equal((await f.guest('request',{version:0})).stage,'denied');
  assert.equal(f.db.rows().filter(r=>r.kind==='request'&&r.type==='event').length,1);
  assert.equal(f.messages.length,1);
});
