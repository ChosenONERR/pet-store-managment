import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {database} from './test_guest_entry_access_db.mjs';
import api from './guest_entry_access.js';
import {supervisedService} from './guest_entry_dispatch.mjs';
import {ownerChannel} from './guest_entry_dispatch_feishu.mjs';

const sha=s=>createHash('sha256').update(s).digest('hex');
const digest=x=>sha(JSON.stringify(x));
const start=Date.parse('2027-01-02T03:00:00Z');
const config={appid:'local',env:'offline',owner:sha('local:offline:shop'),secret:'ab'.repeat(32),preview:false};
const seed=api.initialRow(config);
const response=data=>({status:200,json:async()=>data});
const contact={enabled:true,scope:seed.scope,since:start,appId:'cli_offline',appSecret:'fixture',
  openId:'ou_owner',recipientPin:digest(['cli_offline','ou_owner'])};
const decision={id:'g1',version:3,closed:true,locked:true,inPerson:true};
const ctx=user=>({environment:{WX_APPID:'local',WX_OPENID:user}});
function fixture(){
  const db=database(seed),posts=[],outbox=[];
  const f={db,posts,outbox,time:start,body:{errcode:0},witness:{},delivery:'sent'};
  const clock=()=>f.time;
  function cloud(user){
    return {database:db.sdk,getWXContext:()=>({APPID:'local',ENV:'offline',OPENID:user})};
  }
  f.access=(user,action,extra={},notifyOwner)=>api.service({cloud:cloud(user),clock,config,notifyOwner})(
    {accessVersion:1,action,...extra},ctx(user));
  f.grant=async()=>{
    assert.equal((await f.access('shop','resume',{version:0})).stage,'enabled');
    assert.equal((await f.access('visitor','request',{modeVersion:1,version:0})).stage,'waiting');
    assert.equal((await f.access('shop','approve',{id:'g1',version:2})).stage,'saved');
  };
  f.session={approved:true,isolated:true,batch:'a1'.repeat(32),id:'g1',grant:3,mode:1,start,
    end:start+3600000,door:digest([seed.scope,'fake-client',123])};
  f.device={clientId:'fake-client',lockId:123,accessToken:'fake-auth',request:async(url,init)=>{
    posts.push([url,init]);await f.afterPost?.();
    return response(f.body);
  }};
  f.host=(user='visitor',extra={})=>supervisedService({cloud:cloud(user),config,session:f.session,
    clock,device:f.device,readWitness:async binding=>{
      await f.beforeProof?.();
      return {...binding,source:'onsite',inPerson:true,closed:true,locked:true,deviceReady:true,
        blePassed:true,riderIdle:true,at:f.time,...f.witness};
    },notifyOwner:async(_,event)=>{outbox.push(event);return f.delivery},...extra});
  f.confirm=()=>f.host('shop').confirm(ctx('shop'),decision);
  f.begin=()=>f.host().begin(ctx('visitor'));
  f.finish=()=>f.host().finish(ctx('visitor'),f.ticket);
  f.status=()=>f.host('shop').status(ctx('shop'));
  f.setup=async()=>{
    await f.grant();
    assert.equal((await f.confirm()).stage,'ready');
    const result=await f.begin();
    assert.equal(result.stage,'sampling');
    f.ticket=result.ticket;f.time+=4000;
    return f;
  };
  return f;
}

test('host requires explicit non-preview, isolated account, pinned device and explicit transports',()=>{
  const f=fixture();
  for(const change of [{preview:true},{preview:undefined}])
    assert.throws(()=>f.host('shop',{config:{...config,...change}}));
  for(const change of [{approved:false},{isolated:undefined},{end:start+3600001},{door:'a'.repeat(64)}])
    assert.throws(()=>f.host('shop',{session:{...f.session,...change}}));
  for(const change of [{lockId:124},{request:undefined},{accessToken:''}])
    assert.throws(()=>f.host('shop',{device:{...f.device,...change}}));
  for(const key of ['readWitness','notifyOwner'])assert.throws(()=>f.host('shop',{[key]:null}));
  assert.equal(f.db.counters.writes,0);
});

test('permission alone, wrong identity and stale owner decision cannot authorize a tap',async()=>{
  const f=fixture();await f.grant();
  assert.equal((await f.begin()).stage,'inactive');
  assert.equal((await f.host().confirm(ctx('shop'),decision)).stage,'inactive');
  assert.equal((await f.host().confirm(ctx('visitor'),decision)).stage,'inactive');
  for(const change of [{id:'g2'},{version:2},{closed:false},{locked:false},{inPerson:false}])
    assert.equal((await f.host('shop').confirm(ctx('shop'),{...decision,...change})).stage,'inactive');
  await f.confirm();
  for(const user of ['shop','other'])assert.equal((await f.host(user).begin(ctx(user))).stage,'inactive');
  f.time+=90000;
  assert.equal((await f.begin()).stage,'inactive');
  assert.equal((await f.status()).stage,'expired');
  assert.equal(f.posts.length,0);
});

test('concurrent hosts can reserve only once, repeat taps and a different batch cannot rearm',async()=>{
  const f=await fixture().setup();
  assert.equal((await f.begin()).stage,'inactive');
  assert.equal((await f.host().finish(ctx('visitor'),'11'.repeat(32))).stage,'inactive');
  assert.equal((await f.host('other').finish(ctx('other'),f.ticket)).stage,'inactive');
  const replies=await Promise.all([f.finish(),f.finish(),f.finish()]);
  assert.deepEqual(replies.map(x=>x.stage).sort(),['inactive','inactive','unlocked']);
  assert.ok(f.db.counters.conflicts>0);
  assert.equal((await f.finish()).stage,'inactive');
  assert.equal((await f.confirm()).stage,'inactive');
  f.session.batch='a2'.repeat(32);
  assert.equal((await f.confirm()).stage,'inactive');
  assert.equal(f.posts.length,1);assert.equal(f.outbox.length,1);
  const [url,init]=f.posts[0];
  assert.equal(url,'https://cnapi.ttlock.com/v3/lock/unlock');
  assert.equal(init.redirect,'error');assert.equal(init.method,'POST');
  assert.equal(init.body.get('lockId'),'123');
  assert.deepEqual([...init.body.keys()].sort(),['accessToken','clientId','date','lockId']);
  assert.doesNotMatch(JSON.stringify([replies,f.db.rows(),f.outbox]),new RegExp(f.ticket+'|fake-auth|fake-client|visitor'));
});

test('tap window starts at 3s, ends before 15s and never extends the session or face check',async()=>{
  for(const [offset,allowed] of [[2999,false],[3000,true],[14999,true],[15000,false],[-1,false]]){
    const f=await fixture().setup();f.time=start+offset;
    await f.finish();assert.equal(f.posts.length,Number(allowed));
  }
  const f=fixture();await f.grant();await f.confirm();f.time+=86000;
  f.ticket=(await f.begin()).ticket;f.time+=4000;
  assert.equal((await f.finish()).stage,'inactive');assert.equal(f.posts.length,0);
  const g=fixture();g.session.end=start+4000;await g.setup();await g.finish();
  assert.equal(g.posts.length,0);
});

test('phone claims cannot replace independent fresh evidence and a missing check spends the slot',async()=>{
  for(const change of [{source:'phone'},{blePassed:false},{closed:false},{locked:false},
    {riderIdle:false},{deviceReady:false},{inPerson:false},{door:'other'},{attempt:'old'},
    {binding:'unrelated'},{at:start+6001},{at:start+3000}]){
    const f=await fixture().setup();f.time+=2000;
    f.witness=change;
    assert.equal((await f.finish()).stage,'not_sent');
    assert.equal(f.outbox[0].kind,'not_sent');assert.equal(f.posts.length,0);
    assert.equal((await f.finish()).stage,'inactive');
  }
});

test('pause/resume, revocation and block invalidate an already reserved attempt',async()=>{
  for(const kind of ['pause','revoke','block']){
    const f=await fixture().setup();
    f.beforeProof=async()=>{
      if(kind==='pause'){
        await f.access('shop','pause');await f.access('shop','resume',{version:4});
      }else await f.access('shop',kind,{id:'g1',version:3});
    };
    assert.equal((await f.finish()).stage,'not_sent');
    assert.equal(f.posts.length,0);
  }
});

test('loss of reservation or final permission commit acknowledgement cannot trigger a send',async()=>{
  for(const phase of [1,2]){
    const f=await fixture().setup();
    f.db.fault.lost=f.db.counters.commits+phase;
    await f.finish();
    assert.equal((await f.finish()).stage,'inactive');assert.equal(f.posts.length,0);
    assert.equal((await f.status()).frozen,true);
  }
});

test('device timeout, malformed receipt and explicit failure never re-open or claim physical closure',async()=>{
  for(const [body,stage] of [[null,'uncertain'],[{errcode:'0'},'uncertain'],[{errcode:-1},'failed'],['timeout','uncertain']]){
    const f=await fixture().setup();f.body=body;
    if(body==='timeout')f.afterPost=()=>{throw Error('private timeout')};
    assert.deepEqual(await f.finish(),{stage,frozen:true});
    assert.deepEqual(await f.status(),{stage,frozen:true,notice:'sent'});
    assert.equal((await f.host().status(ctx('visitor'))).stage,'inactive');
    assert.equal((await f.finish()).stage,'inactive');
    assert.equal(f.posts.length,1);assert.equal(f.outbox.length,1);
  }
});

test('failed result storage is frozen and never sends a false success or replays the command',async()=>{
  const f=await fixture().setup();
  f.afterPost=()=>{f.db.fault.reject=true};
  assert.deepEqual(await f.finish(),{stage:'uncertain',frozen:true});
  f.db.fault.reject=false;
  assert.equal((await f.status()).stage,'uncertain');
  await f.finish();assert.equal(f.posts.length,1);assert.equal(f.outbox.length,0);
});

test('notification failure is visible to owner only and cannot issue a second command',async()=>{
  for(const delivery of ['failed','unknown']){
    const f=await fixture().setup();f.delivery=delivery;
    assert.deepEqual(await f.finish(),{stage:'unlocked',frozen:true});
    assert.deepEqual(await f.status(),{stage:'unlocked',frozen:true,notice:delivery});
    await f.finish();assert.equal(f.posts.length,1);assert.equal(f.outbox.length,1);
  }
});

function messenger(f,source='access',overrides={}){
  const calls=[];
  const options={...contact,source,clock:()=>f.time,request:async(url,init)=>{
    calls.push({url,...init,body:JSON.parse(init.body)});
    if(url.endsWith('/internal'))return response({code:0,tenant_access_token:'session-token',expire:7200});
    return response({code:0,data:{message_id:'mock-message'}});
  },...overrides};
  return {calls,options,notify:ownerChannel(options)};
}
test('access event uses a bot private message, does not leak user input and skips earlier pending notices',async()=>{
  const f=fixture(),{notify,calls}=messenger(f);
  await f.access('shop','resume',{version:0});
  const result=await f.access('visitor','request',{modeVersion:1,version:0,recipient:'unauthorized',text:'external'},notify);
  assert.equal(result.stage,'waiting');assert.ok(!Object.hasOwn(result,'notice'));
  assert.equal((await f.access('shop','pause',{},notify)).notice,'sent');
  assert.equal(calls.length,3);
  assert.equal(calls[0].url,'https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal');
  assert.equal(calls[1].url,'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=open_id');
  assert.equal(calls[1].headers.Authorization,'Bearer session-token');
  assert.equal(calls[1].body.receive_id,contact.openId);assert.equal(calls[1].redirect,'error');
  assert.match(calls[1].body.content,/顾客 1.*申请进店/);
  assert.doesNotMatch(calls[1].body.content,/unauthorized|visitor|external|session-token/);
  assert.notEqual(calls[1].body.uuid,calls[2].body.uuid);
  assert.deepEqual(f.db.rows().filter(r=>r.type==='event').map(e=>e.notice),['pending','sent','sent']);
});

test('wrong recipient, pre-activation event, wrong channel, wrong scope and stale message are rejected',async()=>{
  const f=fixture(),{notify,calls,options}=messenger(f);
  for(const change of [{enabled:false},{openId:'ou_another'},{appId:'cli_another'},{request:undefined}])
    assert.throws(()=>ownerChannel({...options,...change}));
  const event={source:'access',kind:'request',scope:seed.scope,time:start,revision:2,id:'g1'};
  for(const change of [{time:start-1},{time:start+1},{scope:'other'},{source:'dispatch'},{kind:'unlocked'},{id:'invalid'}])
    assert.equal(await notify('ignored',{...event,...change}),'failed');
  f.time+=15000;
  assert.equal(await notify('ignored',event),'failed');
  assert.equal(calls.length,0);
});

test('one tenant token in flight, stable message UUID and cache renewal before expiration',async()=>{
  const f=fixture(),{notify,calls}=messenger(f);
  const event={source:'access',kind:'request',scope:seed.scope,time:start,revision:2,id:'g1'};
  await Promise.all([notify('',event),notify('',event)]);
  assert.equal(calls.length,3);assert.equal(calls[1].body.uuid,calls[2].body.uuid);
  f.time+=7140000;await notify('',{...event,time:f.time,revision:5});
  assert.equal(calls.length,5);assert.match(calls[3].url,/internal$/);
});

test('device confirmation precedes notification and ambiguous Feishu replies do not trigger retries',async()=>{
  for(const [reply,status] of [[{code:0,data:{message_id:'ok'}},'sent'],[{code:0},'unknown'],
    [{code:123},'failed'],[null,'unknown']]){
    const f=await fixture().setup();let calls=0,stored,text;
    const {notify}=messenger(f,'dispatch',{request:async(url,init)=>{
      calls++;stored=f.db.rows().find(r=>r.type==='attended').stage;
      if(url.endsWith('/internal'))return response({code:0,tenant_access_token:'mock',expire:7200});
      text=JSON.parse(init.body).content;
      if(!reply)throw Error('network lost');
      return response(reply);
    }});
    const host=f.host('visitor',{notifyOwner:notify});
    await host.finish(ctx('visitor'),f.ticket);
    assert.equal(stored,'unlocked');assert.match(text,/设备回执.*已解锁/);
    assert.doesNotMatch(text,/已关门|已回锁|fake-auth|visitor/);
    assert.equal((await f.status()).notice,status);
    await f.finish();assert.equal(calls,2);assert.equal(f.posts.length,1);
  }
});

test('auth failure is visible on the permission audit and does not roll back the change',async()=>{
  const f=fixture();let calls=0;
  const {notify}=messenger(f,'access',{request:async()=>{calls++;return response({code:22})}});
  const reply=await f.access('shop','resume',{version:0},notify);
  assert.equal(reply.notice,'failed');assert.equal(reply.stage,'enabled');
  assert.equal(f.db.rows().find(r=>r.type==='event').notice,'failed');assert.equal(calls,1);
});

test('late success is uncertain, sends one warning and leaves the gate frozen',async()=>{
  const f=await fixture().setup();
  f.afterPost=()=>{f.time+=5000};
  assert.deepEqual(await f.finish(),{stage:'uncertain',frozen:true});
  assert.equal(f.outbox[0].kind,'uncertain');
  await f.finish();assert.equal(f.posts.length,1);assert.equal(f.outbox.length,1);
});

test('lost private message receipt write leaves only the message uncertain',async()=>{
  const f=await fixture().setup();let calls=0;
  const host=f.host('visitor',{notifyOwner:async()=>{calls++;f.db.fault.reject=true;return 'sent'}});
  await host.finish(ctx('visitor'),f.ticket);
  f.db.fault.reject=false;
  assert.deepEqual(await f.status(),{stage:'unlocked',frozen:true,notice:'unknown'});
  await f.finish();assert.equal(f.posts.length,1);assert.equal(calls,1);
});

test('preview history cannot be claimed even with a sender configured',async()=>{
  const f=fixture(),batch='a1'.repeat(16);
  const cfg={...config,batch,tester:sha(batch+sha('local:offline:visitor')),preview:true};
  const db=database(api.initialRow(cfg));
  const cloud={database:db.sdk,getWXContext:()=>({APPID:'local',ENV:'offline',OPENID:'shop'})};
  const {calls,notify}=messenger(f);
  const opts={cloud,config:cfg,clock:()=>start,notifyOwner:notify};
  const reply=await api.service(opts)({action:'resume',accessVersion:1,version:0},ctx('shop'));
  assert.equal(reply.stage,'enabled');
  assert.equal(await api.deliverNotice({...opts,version:1,manual:true}),'inactive');
  assert.equal(db.rows().find(r=>r.type==='event').notice,'pending');assert.equal(calls.length,0);
});

test('owner never sees a usable tap after emergency pause, even when resumed',async()=>{
  const f=await fixture().setup();
  await f.access('shop','pause');
  assert.equal((await f.status()).stage,'inactive');
  await f.access('shop','resume',{version:4});
  assert.equal((await f.status()).stage,'expired');
  assert.equal((await f.finish()).stage,'inactive');
  assert.equal(f.posts.length,0);
});
