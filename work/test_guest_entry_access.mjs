import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {database} from './test_guest_entry_access_db.mjs';
import api from './guest_entry_access.js';
import {accessClient} from './guest_entry_access_client.js';
import {accessPackage} from './guest_entry_access_package.mjs';
const config={env:'offline-test',appid:'local-app',secret:'1b'.repeat(32),
  owner:createHash('sha256').update('local-app:offline-test:shopOwner').digest('hex')};
const start=Date.parse('2027-01-01T15:59:00Z');
test('platform metadata may accompany an action but cannot supply identity, role or business parameters',async()=>{
  const f=fixture();
  const extra={metadata:{action:'resume',owner:true},userInfo:{openId:'shopOwner'},
    platformTrace:'ignored',envName:config.env};
  assert.equal((await f.owner('enter',extra)).stage,'owner');
  assert.equal((await f.guest('enter',extra)).stage,'paused');
  assert.equal((await f.guest('resume',{...extra,version:0})).stage,'denied');
  for(const field of ['role','id','version','ticket','_action','openid','userId','grant','now','limit','caller','__proto__']){
    assert.equal((await f.guest('enter',{...extra,[field]:'spoof'})).stage,'denied');
  }
  assert.equal(f.counters.writes,0);
});
test('actual package admits only bound owner and test visitor, preview grants cannot transfer',async()=>{
  const batch='a1'.repeat(16);
  const hash=s=>createHash('sha256').update(s).digest('hex');
  const tester=hash(batch+hash('local-app:offline-test:customerA'));
  const cfg={...config,batch,tester,preview:true};
  const db=database(api.initialRow(cfg)),files=await accessPackage();
  let user;
  const env={ACCESS_APP:cfg.appid,ACCESS_ENV:cfg.env,ACCESS_OWNER:cfg.owner,ACCESS_SECRET:cfg.secret,
    ACCESS_BATCH:batch,ACCESS_TESTER:tester};
  const sdk={init(){},database:db.sdk,getWXContext:()=>({APPID:cfg.appid,ENV:cfg.env,OPENID:user})};
  const entry={};
  new Function('require','exports','process',files.get('index.js'))(n=>n==='wx-server-sdk'?sdk:api,entry,{env});
  const call=(id,action,extra={})=>{
    user=id;
    return entry.main({accessVersion:1,action,...extra},{environment:{WX_APPID:cfg.appid,WX_OPENID:id}});
  };
  assert.equal((await call('customerB','enter')).stage,'denied');
  assert.equal((await call('shopOwner','resume',{version:0})).stage,'enabled');
  assert.equal((await call('customerB','request',{version:0,modeVersion:1})).stage,'denied');
  const a=await call('customerA','request',{version:0,modeVersion:1});
  assert.equal(a.stage,'waiting');
  assert.equal((await call('shopOwner','approve',{id:a.id,version:a.version})).stage,'saved');
  assert.equal((await call('customerA','enter')).stage,'granted');
  assert.equal((await call('customerA','begin')).stage,'denied');
  const normal=api.service({config,cloud:sdk});
  assert.equal((await normal({accessVersion:1,action:'enter'},{environment:{WX_APPID:config.appid,WX_OPENID:user}})).stage,'unavailable');
  assert.throws(()=>api.initialRow({...cfg,tester:null}));
  assert.throws(()=>api.initialRow({...cfg,tester:hash(batch+config.owner)}));
});
function fixture(){
  const db=database(api.initialRow(config));
  let now=start;
  const clock=()=>now,tick=ms=>now+=ms;
  function cloud(user,wx={}){
    return {database:db.sdk,getWXContext:()=>({APPID:config.appid,ENV:config.env,OPENID:user,...wx})};
  }
  function call(user,input,options={}){
    const context={environment:{WX_APPID:config.appid,WX_OPENID:user}};
    const service=api.service({cloud:cloud(user,options.wx),config:options.config||config,clock,
      notifyOwner:options.notifyOwner});
    return service({accessVersion:1,...input},options.context||context);
  }
  const guest=(action,data={},user='customerA',options)=>call(user,{action,...data},options);
  const owner=(action,data={},options)=>call('shopOwner',{action,...data},options);
  const open=()=>owner('resume',{version:0});
  async function request(user='customerA',options){
    const {version,modeVersion}=await guest('enter',{},user);
    return guest('request',{version,modeVersion},user,options);
  }
  const edit=(action,{id,version})=>owner(action,{id,version});
  const list=(tab='waiting',data={})=>owner('list',{tab,...data});
  const deliver=(version,notifyOwner,manual=false)=>api.deliverNotice({cloud:cloud('host'),config,clock,
    notifyOwner,version,manual});
  return {...db,call,guest,owner,open,request,edit,list,deliver,tick};
}
test('separate package contains only the approved handler, adapter, notice formatter and dependency pins',async()=>{
  const files=await accessPackage();
  assert.deepEqual([...files.keys()].sort(),['guest_entry_access.js','guest_entry_access_store.js',
    'guest_entry_notice.js','index.js','package.json']);
  const main=files.get('index.js');
  assert.equal(JSON.parse(files.get('package.json')).dependencies['wx-server-sdk'],'3.0.1');
  assert.doesNotMatch([...files.values()].join(''),/guest_trial_state|guest_pilot_state|guest_entry_ops|ttlock|fetch\(|\.sendMessage\(/i);
  const output={};
  const mock={init(){},getWXContext:()=>({})};
  new Function('require','exports','process',main)(name=>name==='wx-server-sdk'?mock:api,output,{env:{}});
  assert.deepEqual(Object.keys(output),['main']);
  assert.equal((await output.main({accessVersion:1,action:'enter'},{})).stage,'denied');
});
test('default paused, only owner may resume, no admin init or door endpoint',async()=>{
  const f=fixture();
  assert.equal((await f.guest('enter')).stage,'paused');
  assert.equal((await f.owner('enter')).stage,'owner');
  for(const action of ['resume','pause','approve','list','state','initialize','begin','unlock','reserve','observe','simulate','deliverNotice']){
    assert.equal((await f.guest(action)).stage,'denied');
  }
  assert.equal((await f.owner('request',{version:0,modeVersion:0})).stage,'denied');
  assert.equal(f.counters.writes,0);
  assert.equal((await f.open()).stage,'enabled');
  assert.equal((await f.open()).stage,'stale');
});
test('cross-app, environment, caller spoofing and old protocols rejected before storage',async()=>{
  const f=fixture();
  for(const options of [{wx:{APPID:'other'}},{wx:{ENV:'other'}},{wx:{FROM_APPID:'other'}},
    {wx:{OPENID:'shopOwner'}},{context:{environment:'{}'}},{config:{...config,secret:''}}]){
    assert.equal((await f.guest('enter',{},'customerA',options)).stage,'denied');
  }
  for(const x of [{accessVersion:2},{tapVersion:1},{role:'owner'},{openid:'shopOwner'},{id:'g1'},
    {now:start},{owner:true},{envName:'elsewhere'},{action:'__proto__'},{action:['enter']}]){
    assert.equal((await f.guest('enter',x)).stage,'denied');
  }
  assert.equal(f.counters.reads,0);
  const r=await f.guest('enter',{userInfo:{openId:'shopOwner'}},'customerA',
    {context:{environment:JSON.stringify({WX_APPID:config.appid,WX_OPENID:'customerA'})}});
  assert.equal(r.stage,'paused');
});
test('independent accounts and durable authorization survive separate cloud invocations, no personal data returned',async()=>{
  const f=fixture();await f.open();
  const a=await f.request(),b=await f.request('customerB');
  assert.equal(a.stage,'waiting');assert.equal(a.remaining,300000);
  assert.notEqual(a.id,b.id);assert.equal((await f.list()).rows.length,2);
  assert.equal((await f.edit('approve',a)).stage,'saved');
  assert.equal((await f.guest('enter')).stage,'granted');
  assert.equal((await f.guest('enter',{},'customerB')).stage,'waiting');
  assert.equal((await f.guest('cancel',{ticket:a.ticket},'customerB')).stage,'stale');
  const members=await f.list('members');
  assert.doesNotMatch(JSON.stringify([members,await f.list('log'),a,b]),/[a-f0-9]{64}|subject|scope|OPENID/);
  assert.doesNotMatch(JSON.stringify(f.rows()),/customerA|customerB|shopOwner/);
  assert.equal(f.rows().filter(r=>r.type==='member').length,2);
});
test('repeated request and status reads do not write, reload a full history, or notify again',async()=>{
  const f=fixture();await f.open();
  const a=await f.request(),before={...f.counters};
  for(let i=0;i<40;i++)assert.equal((await f.guest('enter')).ticket,a.ticket);
  assert.equal(f.counters.reads-before.reads,80);
  let n=0;
  assert.equal((await f.request('customerA',{notifyOwner:()=>{n++}})).ticket,a.ticket);
  assert.equal(n,0);assert.equal(f.counters.writes,before.writes);assert.equal(f.counters.queries,0);
});
test('five-minute expiry, application cancellation and stale approval are bound to the original version',async()=>{
  const f=fixture();await f.open();const a=await f.request();
  f.tick(299999);assert.equal((await f.guest('enter')).remaining,1);
  f.tick(1);assert.equal((await f.edit('approve',a)).stage,'stale');
  assert.equal((await f.list()).rows.length,0);
  assert.equal((await f.guest('enter')).stage,'new');
  const b=await f.request();
  assert.equal((await f.guest('cancel',{ticket:a.ticket})).stage,'stale');
  assert.equal((await f.guest('cancel',{ticket:b.ticket})).stage,'cancelled');
  assert.equal((await f.edit('approve',b)).stage,'stale');
  assert.equal((await f.guest('request',{version:a.version,modeVersion:a.modeVersion})).stage,'stale');
});
test('refuse, grant, revoke, block and unblock require fresh decisions',async()=>{
  const f=fixture();await f.open();
  const a=await f.request();await f.edit('refuse',a);const b=await f.request();
  assert.equal((await f.edit('approve',a)).stage,'stale');
  await f.edit('approve',b);
  const granted=await f.guest('enter');
  await f.edit('revoke',granted);
  assert.equal((await f.guest('enter')).stage,'new');
  await f.edit('block',await f.guest('enter'));
  assert.equal((await f.guest('request',{version:0,modeVersion:1})).stage,'blocked');
  const [blocked]=(await f.list('members',{filter:'blocked'})).rows;
  await f.edit('unblock',blocked);
  assert.equal((await f.guest('enter')).stage,'new');
});
test('pause is constant cost, clears pending epoch, preserves granted customers, blocks stale resume',async()=>{
  const f=fixture();await f.open();
  await f.edit('approve',await f.request());
  const pending=await f.request('customerB');
  const pre=await f.guest('enter',{},'customerC');
  const writes=f.counters.writes;
  await f.owner('pause');assert.equal(f.counters.writes-writes,2);
  assert.equal((await f.guest('enter')).stage,'paused');
  assert.equal((await f.open()).stage,'stale');
  const {version}=await f.owner('state');await f.owner('resume',{version});
  assert.equal((await f.guest('enter')).stage,'granted');
  assert.equal((await f.edit('approve',pending)).stage,'stale');
  assert.equal((await f.list()).rows.length,0);
  assert.equal((await f.guest('request',{version:pre.version,modeVersion:pre.modeVersion},'customerC')).stage,'stale');
});
test('cursor pages read at most nine documents, stable under new applications, date in China time',async()=>{
  const f=fixture();await f.open();
  for(let i=1;i<=17;i++)await f.request('user'+i);
  const before=f.counters.returned;
  const first=await f.list();assert.equal(first.rows.length,8);assert.equal(f.counters.returned-before,9);
  f.tick(60001);await f.request('another');
  const second=await f.list('waiting',{before:first.before});
  const third=await f.list('waiting',{before:second.before});
  assert.equal(third.before,null);assert.equal(third.rows.length,1);
  assert.equal(new Set([...first.rows,...second.rows,...third.rows].map(x=>x.id)).size,17);
  assert.equal((await f.list('log',{date:'2027-01-02'})).rows.length,1);
  assert.equal((await f.list('members',{id:'g10'})).rows[0].id,'g10');
  assert.equal((await f.list('log',{id:'g1',date:'2027-01-01'})).rows[0].kind,'request');
});
test('query filters and update targets accept no raw operators, columns or client clocks',async()=>{
  const f=fixture();
  for(const data of [{tab:'unknown'},{id:{$ne:null}},{id:'g01'},{before:-1},{filter:'new'},
    {date:'2027-02-31',tab:'log'},{limit:999},{action:'approve',version:1,id:'control'}]){
    assert.equal((await f.list('members',data)).stage,'denied');
  }
  assert.equal(f.counters.reads,0);
});
test('two simultaneous reviewers can commit only one decision',async()=>{
  const f=fixture();await f.open();const a=await f.request();
  const replies=await Promise.all([f.edit('approve',a),f.edit('refuse',a)]);
  assert.deepEqual(replies.map(r=>r.stage).sort(),['saved','unavailable']);
  assert.equal(f.counters.conflicts,1);
  assert.equal((await f.list('log',{id:a.id})).rows.length,2);
  assert.equal((await f.edit('approve',a)).stage,'stale');
});
test('one consistent member and one notification after simultaneous submissions',async()=>{
  const f=fixture();await f.open();
  const replies=await Promise.all([f.request(),f.request()]);
  assert.equal(replies.filter(r=>r.stage==='waiting').length,1);
  assert.equal((await f.list()).rows.length,1);
  assert.equal((await f.list('notices',{id:'g1'})).rows.length,1);
});
test('failed audit insertion rolls back all writes and suppresses owner notice',async()=>{
  const f=fixture();await f.open();const before=structuredClone(f.rows());
  f.fault.failOn='event';let sends=0;
  assert.equal((await f.request('customerA',{notifyOwner:()=>{sends++}})).stage,'unavailable');
  assert.deepEqual(f.rows(),before);assert.equal(sends,0);
});
test('lost commit reply is resolved by reading state with no automatic replay',async()=>{
  const f=fixture();await f.open();f.fault.lost=2;
  assert.equal((await f.request()).stage,'unavailable');
  assert.equal((await f.guest('enter')).stage,'waiting');
  assert.equal(f.counters.commits,2);
  assert.equal((await f.list('log',{id:'g1'})).rows.length,1);
});
test('wrong binding, clock rollback, damaged membership and unavailable database fail closed',async()=>{
  const f=fixture();await f.open();await f.request();
  for(const other of [{secret:'ac'.repeat(32)},{owner:'bb'.repeat(32)}]){
    assert.equal((await f.guest('enter',{},'customerA',{config:{...config,...other}})).stage,'unavailable');
  }
  f.tick(-1);assert.equal((await f.guest('enter')).stage,'unavailable');f.tick(1);
  f.rows().find(r=>r.type==='member').state='broken';
  assert.equal((await f.guest('enter')).stage,'unavailable');
  f.fault.offline=true;
  assert.deepEqual(await f.owner('state'),{accessVersion:1,stage:'unavailable'});
});
test('notification failure is isolated, only explicit failed delivery can be manually retried',async()=>{
  const f=fixture();await f.open();let n=0;
  const send=async text=>{assert.match(text,/申请进店/);assert.doesNotMatch(text,/customerA|OPENID/);n++;return 'failed'};
  const a=await f.request('customerA',{notifyOwner:send});
  assert.equal(a.stage,'waiting');assert.equal(n,1);
  assert.equal((await f.list('notices')).rows[0].notice,'failed');
  assert.equal(await f.deliver(a.version,send),'inactive');
  assert.equal(await f.deliver(a.version,async()=>{n++;return 'sent'},true),'sent');
  assert.equal(await f.deliver(a.version,send,true),'inactive');
  assert.equal(n,2);assert.equal((await f.guest('enter')).stage,'waiting');
});
test('only one notifier claims a specific event, unknown delivery is never retried',async()=>{
  const f=fixture();await f.open();const a=await f.request();let sent=0;
  const send=async()=>{sent++;throw Error('private')};
  await Promise.all([f.deliver(a.version,send),f.deliver(a.version,send)]);
  assert.equal(sent,1);assert.equal((await f.list('notices')).rows[0].notice,'unknown');
  await f.deliver(a.version,send,true);assert.equal(sent,1);
});
test('superseded application cannot trigger obsolete reminder',async()=>{
  const f=fixture();await f.open();const a=await f.request();await f.edit('approve',a);
  let sent=0;assert.equal(await f.deliver(a.version,()=>{sent++}),'inactive');
  assert.equal(sent,0);assert.equal((await f.list('notices',{id:a.id})).rows[0].notice,'closed');
});
test('approval expiring while transaction writes are in flight cannot become a grant',async()=>{
  const f=fixture();await f.open();const a=await f.request();
  f.tick(299999);
  f.fault.beforeWrite=row=>{if(row.kind==='approve')f.tick(1)};
  assert.equal((await f.edit('approve',a)).stage,'unavailable');
  assert.equal((await f.guest('enter')).stage,'new');
  assert.equal((await f.list('log',{id:a.id})).rows.length,1);
});
test('unknown commit while claiming a message neither sends nor reclaims',async()=>{
  const f=fixture();await f.open();const a=await f.request();
  let sent=0;const send=()=>{sent++;return 'sent'};
  f.fault.lost=f.counters.commits+1;
  assert.equal(await f.deliver(a.version,send),'unknown');
  f.tick(15000);assert.equal(await f.deliver(a.version,send,true),'inactive');
  assert.equal((await f.list('notices')).rows[0].notice,'unknown');
  assert.equal(sent,0);
});
function phone(f,user='customerA'){
  const displayed=[],requests=[];
  let timer;
  const client=accessClient({env:config.env,cloud:{async callFunction({name,config:cfg,data}){
    assert.equal(name,'guest_access');assert.equal(cfg.env,config.env);
    requests.push(data.action);
    return {result:await f.call(user,data)};
  }},display:r=>displayed.push(r),
  schedule(fn,ms){assert.ok(!timer);timer={fn,ms};return timer},
  cancel(t){if(t===timer)timer=null}});
  return {client,requests,displayed,timer:()=>timer,async advance(){
    const {fn,ms}=timer;timer=null;f.tick(ms);await fn();
  }};
}
test('mini client and cloud service handle owner/visitor handoff with one request and no hidden reads',async()=>{
  const f=fixture(),owner=phone(f,'shopOwner'),guest=phone(f);
  const state=await owner.client.show();assert.equal(state.stage,'owner');
  assert.equal((await owner.client.resume(state.version)).stage,'enabled');
  await guest.client.show();
  await Promise.all([guest.client.request(),guest.client.request()]);
  assert.equal(guest.requests.filter(a=>a==='request').length,1);
  const stale=guest.timer();guest.client.hide();await stale.fn();
  assert.equal(guest.requests.length,2);
  const [row]=(await owner.client.list('waiting')).rows;
  assert.equal((await owner.client.decide('approve',row)).stage,'saved');
  assert.equal((await guest.client.show()).stage,'granted');
  assert.ok(!guest.timer());assert.deepEqual(guest.requests,['enter','request','enter']);
  assert.equal((await guest.client.decide('revoke',row)).stage,'denied');
});
test('five minutes of unanswered foreground waiting use bounded reads without background jobs',async()=>{
  const f=fixture();await f.open();const p=phone(f);
  await p.client.show();await p.client.request();
  const writes=f.counters.writes;
  const delays=[];
  while(p.timer()&&delays.length<30){delays.push(p.timer().ms);await p.advance()}
  assert.deepEqual(delays.slice(0,4),[2500,5000,10000,15000]);
  assert.equal(delays.reduce((sum,n)=>sum+n,0),300000);
  assert.equal(delays.length,22);
  assert.equal(p.displayed.at(-1).stage,'new');assert.ok(!p.timer());
  assert.equal(f.counters.writes,writes);
});
test('foreground refresh sees remote approval and stops scheduled work',async()=>{
  const f=fixture();await f.open();const p=phone(f);
  await p.client.show();const a=await p.client.request();
  await f.edit('approve',a);await p.advance();
  assert.equal(p.displayed.at(-1).stage,'granted');assert.ok(!p.timer());
});
test('lost phone response never causes an automatic mutation or another poll',async()=>{
  const f=fixture();await f.open();const p=phone(f);
  await p.client.show();f.fault.lost=2;
  await p.client.request();assert.equal(p.displayed.at(-1).stage,'unavailable');
  assert.ok(!p.timer());await p.client.request();assert.equal(p.requests.length,2);
  await p.client.show();assert.equal(p.displayed.at(-1).stage,'waiting');
  await p.client.withdraw();assert.equal(p.displayed.at(-1).stage,'cancelled');assert.ok(!p.timer());
});
test('response arriving after hide does not update a different session',async()=>{
  let resolve;
  const seen=[];
  const client=accessClient({env:'test',cloud:{callFunction:()=>new Promise(r=>{resolve=r})},
    display:r=>seen.push(r)});
  const pending=client.show();client.hide();
  resolve({result:{accessVersion:1,stage:'new',modeVersion:1,version:0}});
  await pending;assert.equal(client.request(),undefined);assert.deepEqual(seen,[]);
});
test('lost notice acknowledgement never undoes approval or repeats a message',async()=>{
  const f=fixture();await f.open();const a=await f.request();
  f.fault.lost=4;
  let sends=0;
  const send=()=>{sends++;return 'sent'};
  assert.equal(await f.deliver(a.version,send),'unknown');
  assert.equal(await f.deliver(a.version,send,true),'inactive');
  assert.equal(sends,1);
  assert.equal((await f.list('notices')).rows[0].notice,'sent');
  assert.equal((await f.edit('approve',a)).stage,'saved');
});
test('expired and paused application notices are closed without background updates',async()=>{
  const f=fixture();await f.open();await f.request();
  f.tick(300000);
  const writes=f.counters.writes;
  assert.equal((await f.list('notices')).rows[0].notice,'closed');
  assert.equal(f.counters.writes,writes);
  await f.request();await f.owner('pause');
  const notices=(await f.list('notices')).rows;
  assert.equal(notices[0].notice,'pending');
  assert.ok(notices.slice(1).every(e=>e.notice==='closed'));
});
test('missing control state never triggers automatic initialization or a fallback store',async()=>{
  const f=fixture();
  f.rows()[0].type='wrong';
  assert.equal((await f.guest('enter')).stage,'unavailable');
  assert.equal((await f.open()).stage,'unavailable');
  assert.equal(f.counters.writes,0);
});
