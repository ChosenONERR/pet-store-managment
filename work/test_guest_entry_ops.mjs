import test from 'node:test';
import assert from 'node:assert/strict';
import ops from './guest_entry_ops.js';

const facts={ble:true,online:true,locked:true,closed:true,presence:true};
const start=Date.parse('2027-01-02T12:00:00+08:00');
async function fixture(alertAt=0){
  let t=start;
  const store=ops.memory(),options={store,clock:()=>t,alertAt};
  const host=ops.create(options),{owner,guest,device}=host;
  const board=(tab='waiting',fields={})=>owner({action:'board',tab,...fields});
  const member=async id=>(await board('members',{search:id.slice(1)})).rows[0];
  const edit=async(id,action)=>owner({id,action,version:(await member(id)).version});
  async function grant(id='g1'){
    await guest(id)({action:'request'});
    assert.equal((await edit(id,'approve')).stage,'saved');
  }
  const begin=async(id='g1')=>(await guest(id)({action:'begin'})).key;
  const reserve=(key,id='g1',fields={})=>device({action:'reserve',key,id,...facts,checkedAt:t,...fields});
  async function run(outcome='acknowledged',id='g1'){
    const key=await begin(id);t+=3000;
    const {attempt}=await reserve(key,id);
    assert.ok(attempt);
    assert.equal((await device({action:'resolve',attempt,id,outcome})).stage,outcome);
    return attempt;
  }
  const check=attempt=>owner({action:'checked',attempt,closed:true,locked:true});
  assert.equal((await guest('g1')({action:'enter'})).stage,'paused');
  await owner({action:'resume',version:0});
  return {...host,store,board,member,edit,grant,begin,reserve,run,check,
    tick:ms=>t+=ms,clock:options.clock,restart:()=>ops.create(options)};
}
test('roles are bound by host, visitor cannot see other subjects or issue evidence',async()=>{
  const f=await fixture();
  await f.grant('g2');
  for(const x of [{action:'board'},{action:'approve'},{action:'reserve',...facts},
    {action:'enter',id:'g2'},{action:'begin',role:'owner'},{action:'begin',now:start}]){
    assert.equal((await f.guest('g1')(x)).stage,'denied');
  }
  assert.equal((await f.guest('__proto__')({action:'enter'})).stage,'denied');
  assert.equal((await f.guest('g1')({action:'enter'})).stage,'new');
});
test('duplicate applications coalesce and old tickets cannot cancel or approve a replacement',async()=>{
  const f=await fixture(),g=f.guest('g1');
  const [{ticket},b]=await Promise.all([g({action:'request'}),g({action:'request'})]);
  assert.equal(b.ticket,ticket);
  assert.equal((await f.board()).count,1);
  await g({action:'cancel',ticket});
  await g({action:'request'});
  assert.equal((await g({action:'cancel',ticket})).stage,'denied');
  assert.equal((await f.owner({action:'approve',id:'g1',version:ticket})).stage,'stale');
  assert.equal((await f.edit('g1','refuse')).stage,'saved');
  assert.equal((await g({action:'enter'})).stage,'new');
});
test('approval expires exactly at 5 min, grants never start detection',async()=>{
  const f=await fixture();
  for(const id of ['g1','g2'])await f.guest(id)({action:'request'});
  const version=(await f.member('g2')).version;
  f.tick(299999);await f.edit('g1','approve');f.tick(1);
  assert.equal((await f.owner({action:'approve',id:'g2',version})).stage,'stale');
  assert.equal((await f.board()).count,0);
  assert.equal((await f.store.read()).people.g1.scan,null);
  assert.equal((await f.guest('g1')({action:'enter'})).stage,'granted');
});
for(const action of ['block','revoke','pause','leave'])test(action+' invalidates old scan',async()=>{
  const f=await fixture();await f.grant();
  const key=await f.begin();
  if(action==='leave')await f.guest('g1')({action:'leave',key});
  else if(action==='pause'){
    await f.guest('g2')({action:'request'});
    await f.owner({action:'pause'});
    assert.equal((await f.board()).count,0);
    assert.equal((await f.owner({action:'resume',version:0})).stage,'stale');
    await f.owner({action:'resume',version:(await f.board()).version});
  }else{
    await f.edit('g1',action);
    if(action==='block'){
      assert.equal((await f.guest('g1')({action:'request'})).stage,'blocked');
      await f.edit('g1','unblock');
    }
    assert.equal((await f.guest('g1')({action:'enter'})).stage,'new');
    await f.grant();
  }
  f.tick(4000);assert.equal((await f.reserve(key)).stage,'expired');
});
test('incomplete or old site evidence fails, scan and evidence deadlines are exclusive',async()=>{
  for(const [ms,field,expect] of [[2999,{},'weak'],[15000,{},'expired'],[4000,{ble:false},'weak'],
    [4000,{checkedAt:start+1000},'denied'],[4000,{checkedAt:start+4001},'denied'],
    ...['checkedAt','locked','closed','online','presence'].map(k=>[5000,{[k]:undefined},'denied'])]){
    const f=await fixture();await f.grant();const key=await f.begin();f.tick(ms);
    assert.equal((await f.reserve(key,'g1',field)).stage,expect);
    assert.equal((await f.reserve(key)).stage,'expired');
    assert.equal((await f.board()).active,null);
  }
});
test('two customers, two workers, only one reservation and one final receipt',async()=>{
  const f=await fixture();await f.grant();await f.grant('g2');
  const a=await f.begin(),b=await f.begin('g2');
  assert.equal((await f.guest('g1')({action:'begin'})).stage,'busy');
  f.tick(4500);
  const other=f.restart();
  const result=await Promise.all([f.reserve(a),other.device({action:'reserve',key:b,id:'g2',...facts,checkedAt:f.clock()})]);
  assert.deepEqual(result.map(r=>r.stage).sort(),['busy','reserved']);
  const {id,key:attempt}=(await f.store.read()).active;
  const x={action:'resolve',id,attempt,outcome:'acknowledged'};
  const receipt=await Promise.all([f.device(x),other.device(x)]);
  assert.deepEqual(receipt.map(r=>r.stage).sort(),['acknowledged','inactive']);
  assert.equal((await f.guest(id==='g1'?'g2':'g1')({action:'receipt',attempt})).stage,'unknown');
  assert.equal((await f.board()).totals.success,1);
  f.tick(60000);assert.equal((await f.board()).active.stage,'acknowledged');
  assert.equal((await f.owner({action:'checked',attempt,locked:true})).stage,'stale');
  assert.equal((await f.check(attempt)).stage,'checked');
  assert.equal((await f.check(attempt)).stage,'stale');
});
for(const action of ['pause','timeout','block','revoke'])test(action+' during pending receipt freezes door until inspection',async()=>{
  const f=await fixture();await f.grant();await f.grant('g2');
  const key=await f.begin();f.tick(3500);const {attempt}=await f.reserve(key);
  if(action==='timeout')f.tick(5000);
  else if(action==='pause')await f.owner({action:'pause'});
  else await f.edit('g1',action);
  const again=f.restart();
  assert.equal((await again.device({action:'resolve',attempt,id:'g1',outcome:'acknowledged'})).stage,'inactive');
  assert.equal((await f.board()).active.stage,'uncertain');
  assert.equal((await again.guest('g2')({action:'begin'})).stage,action==='pause'?'paused':'busy');
  assert.equal((await f.check(attempt)).stage,'checked');
});
test('five second cooldown and six in five minutes, one limit alert per window',async()=>{
  const f=await fixture();await f.grant();await f.grant('g2');
  for(let i=0;i<6;i++){
    await f.run('failed');f.tick(4999);
    assert.equal((await f.guest('g2')({action:'enter'})).remaining,1);
    f.tick(1);
  }
  for(let i=0;i<2;i++)assert.equal((await f.guest('g1')({action:'begin'})).stage,'limited');
  assert.equal((await f.store.read()).events.filter(e=>e.kind==='limited').length,1);
  f.tick(303000-(f.clock()-start));assert.ok(await f.begin());
});
test('mock notices are separate from door state, explicit retry only after known failure',async()=>{
  const f=await fixture();await f.grant();await f.run();
  const {key}= (await f.board('notices')).rows[0];
  const claim={action:'claim',key};
  const {delivery,text}=await f.notifier(claim);
  assert.match(text,/访客 0001/);
  assert.equal((await f.notifier(claim)).stage,'inactive');
  await f.notifier({action:'ack',key,delivery,status:'failed'});
  assert.equal((await f.notifier(claim)).stage,'inactive');
  const retry=await f.notifier({...claim,manual:true});
  assert.equal((await f.notifier({action:'ack',key,delivery,status:'sent'})).stage,'inactive');
  f.tick(15000);
  assert.equal((await f.notifier({action:'ack',key,delivery:retry.delivery,status:'sent'})).stage,'inactive');
  assert.equal((await f.notifier({...claim,manual:true})).stage,'inactive');
  const b=await f.board('notices',{filter:'unknown'});
  assert.equal(b.count,1);assert.equal(b.active.stage,'acknowledged');
});
test('paging, status, date and anonymous lookup, reads cause no ordinary writes',async()=>{
  const f=await fixture();
  for(let i=1;i<=12;i++)await f.guest('g'+i)({action:'request'});
  const before=await f.store.read();
  assert.equal((await f.board('waiting',{page:2})).rows.length,4);
  assert.equal((await f.board('members',{filter:'waiting',search:'0010'})).rows[0].id,'g10');
  assert.equal((await f.board('log',{date:'2027-01-01'})).count,0);
  assert.equal((await f.board('log',{date:'2027-01-02',filter:'access'})).count,13);
  assert.equal((await f.board('members',{search:'*'})).stage,'invalid');
  assert.deepEqual(await f.store.read(),before);
});
test('budget warning once daily, reset at Shanghai midnight',async()=>{
  const f=await fixture(2);
  for(let i=0;i<4;i++)await f.board();
  assert.equal((await f.board('log',{filter:'alarm'})).count,1);
  f.tick(12*3600000);
  assert.equal((await f.board()).usage.reads,1);
  assert.equal((await f.board('log',{filter:'alarm'})).count,2);
});
test('commit with lost acknowledgement cannot cause a second reservation',async()=>{
  const f=await fixture();await f.grant();const key=await f.begin();f.tick(4000);
  const lost=ops.create({clock:f.clock,store:{read:f.store.read,async commit(...args){
    await f.store.commit(...args);throw Error();
  }}});
  assert.equal((await lost.device({action:'reserve',id:'g1',key,...facts,checkedAt:f.clock()})).stage,'unavailable');
  assert.equal((await f.reserve(key)).stage,'expired');
  f.tick(5000);assert.equal((await f.board()).active.stage,'uncertain');
});
test('missing ledger, rollback, corruption and unresolved store conflicts fail closed',async()=>{
  const f=await fixture();await f.grant();await f.run('uncertain');
  const row=await f.store.read();
  for(const data of [null,{}, {...row,active:null},{...row,events:[]}]){
    assert.equal((await ops.create({store:ops.memory(data),clock:f.clock}).guest('g1')({action:'begin'})).stage,'unavailable');
  }
  f.tick(-10);assert.equal((await f.board()).stage,'unavailable');f.tick(10);
  let calls=0;
  const conflict=ops.create({store:{read:f.store.read,commit:async()=>{calls++;return false}},clock:f.clock});
  assert.equal((await conflict.owner({action:'pause'})).stage,'unavailable');assert.equal(calls,3);
});
test('access snapshots must agree with latest decision, pause and door history',async()=>{
  const f=await fixture();await f.grant();
  const granted=(await f.store.read()).people.g1;
  await f.run('failed');await f.edit('g1','revoke');await f.owner({action:'pause'});
  const row=await f.store.read();
  for(const data of [{...row,enabled:true},{...row,recent:[]},{...row,people:{g1:granted}}]){
    const host=ops.create({store:ops.memory(data),clock:f.clock});
    assert.equal((await host.guest('g1')({action:'begin'})).stage,'unavailable');
  }
});
test('30 idle status checks below the alert threshold have zero writes and no duplicate notices',async()=>{
  const f=await fixture(50);await f.grant();
  const before=await f.store.read();
  for(let i=0;i<30;i++)await f.guest('g1')({action:'enter'});
  assert.deepEqual(await f.store.read(),before);
  for(let i=0;i<30;i++)await f.board();
  const after=await f.store.read();
  assert.equal(after.rev,before.rev+1);
  assert.equal(after.events.at(-1).kind,'alert');
  assert.equal(after.events.at(-1).notice,'pending');
});
test('concurrent approvals do not overwrite a decision or emit duplicate audit entries',async()=>{
  const f=await fixture();
  const {ticket:version}=await f.guest('g7')({action:'request'});
  const a=await Promise.all(['approve','refuse','block'].map(action=>f.restart().owner({action,id:'g7',version})));
  assert.deepEqual(a.map(r=>r.stage).sort(),['saved','stale','stale']);
  assert.equal((await f.board('log',{search:'0007'})).count,2);
});
