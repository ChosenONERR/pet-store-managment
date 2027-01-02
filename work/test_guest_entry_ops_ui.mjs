import test from 'node:test';
import assert from 'node:assert/strict';
import ops from './guest_entry_ops.js';
import ui from './guest_entry_ops_ui.js';
import demo from './guest_entry_ops_demo.js';
import {ownerPage,demoPage} from './guest_entry_ops_phone.js';
import {simulatedGuest} from './guest_entry_ops_guest.js';

const event=dataset=>({currentTarget:{dataset}});
function mount(page){
  page.setData=function(changes){Object.assign(this.data,changes)};
  page.onLoad();
  return page;
}
async function setup(t){
  let now=Date.parse('2027-01-02T09:30:00+08:00');
  const store=ops.memory(),host=ops.create({clock:()=>now,store});
  await host.owner({action:'resume',version:0});
  let finish;
  const stats={scans:0,receipts:0,site:true,outcome:'acknowledged'};
  const page=mount(simulatedGuest({host,id:'g5',
    scan(done){stats.scans++;finish=done;return ()=>{stats.cancelled=true}},
    site:()=>({presence:stats.site,locked:true,closed:true,online:true,checkedAt:now}),
    receipt:()=>{stats.receipts++;if(stats.outcome==='lost')throw Error();return stats.outcome}
  }));
  const owner=mount(ownerPage(host,async()=>true));
  t.after(()=>{owner.onUnload();page.onUnload()});
  const tap=action=>page.tap(event({action}));
  const sample=async(median=-63)=>{now+=3500;await finish({median})};
  await page.onShow();
  async function approve(){
    await tap('apply');await owner.onShow();
    assert.equal(owner.data.v.rows[0].name,'访客 0005');
    await owner.change(event({action:'approve',index:0}));
    await page.onHide();await page.onShow();
    assert.equal(page.data.stage,'granted');
  }
  return {page,owner,stats,store,host,tap,sample,approve};
}
test('original guest and owner pages: new application and approval are separate from single click',async t=>{
  const f=await setup(t);
  assert.equal(f.page.data.stage,'new');await f.approve();
  assert.equal(f.stats.scans,0);
  await Promise.all([f.tap('open'),f.tap('open')]);
  assert.equal(f.stats.scans,1);await f.sample();assert.equal(f.page.data.stage,'done');
  assert.equal(f.stats.receipts,1);await f.owner.reload();
  assert.equal(f.owner.data.v.active.stage,'acknowledged');
  await f.owner.change(event({action:'checked'}));assert.equal(f.owner.data.v.active,null);
  await f.page.onHide();await f.page.onShow();
  assert.equal(f.page.data.stage,'limited');assert.equal(f.stats.scans,1);
});
test('withdrawal, background interruption and stale callbacks cannot open',async t=>{
  const f=await setup(t);
  await f.tap('apply');await f.tap('cancel');
  assert.equal(f.page.data.stage,'cancelled');
  await f.approve();await f.tap('open');await f.page.onHide();
  assert.ok(f.stats.cancelled);await f.sample();await f.page.onShow();
  assert.equal(f.page.data.stage,'granted');assert.equal(f.stats.receipts,0);
});
test('insufficient BLE and missing site evidence both stop before receipt',async t=>{
  const f=await setup(t);await f.approve();await f.tap('open');await f.sample(-90);
  assert.equal(f.page.data.stage,'retry');
  f.stats.site=false;await f.tap('open');await f.sample();
  assert.equal(f.page.data.stage,'paused');assert.equal(f.stats.receipts,0);
});
test('remote revocation during sampling stops the current request',async t=>{
  const f=await setup(t);await f.approve();await f.tap('open');
  await f.owner.select(event({tab:'members'}));await f.owner.change(event({action:'revoke',index:0}));
  await f.sample();assert.equal(f.stats.receipts,0);
  assert.equal(f.owner.data.v.rows[0].state,'new');
});
test('lost mock receipt and return to app never replay an open',async t=>{
  const f=await setup(t);await f.approve();f.stats.outcome='lost';
  await f.tap('open');await f.sample();await f.page.onHide();await f.page.onShow();
  await f.tap('open');assert.equal(f.stats.receipts,1);
  assert.equal(f.page.data.stage,'paused');await f.owner.reload();
  assert.equal(f.owner.data.v.active.stage,'uncertain');
});
test('demo seeded with fake visitors, timeout blocks next guest, notification retries do not change state',async()=>{
  const d=await demo(ops);
  const p=mount(ownerPage(d,async()=>true));await p.onShow();
  assert.equal(p.data.v.count,3);
  assert.equal((await d.apply()).stage,'waiting');
  await p.reload();assert.equal(p.data.v.count,4);
  await p.change(event({action:'approve',index:3}));
  const target=(await d.choices())[0];assert.equal(target.key,'g101');
  await d.arrive(target.key,'timeout');assert.equal((await d.arrive('g5','acknowledged')).stage,'busy');
  await p.select(event({tab:'notices',filter:'failed'}));
  assert.equal(p.data.v.count,1);assert.equal(p.data.v.active.stage,'uncertain');
  await p.change(event({action:'retry',index:0}));assert.equal(p.data.v.count,0);
  assert.equal(p.data.v.active.stage,'uncertain');
  await p.change(event({action:'checked'}));
  assert.equal(p.data.v.active,null);p.onHide();
});
test('offline phone confirmation can cancel and narrow by member, status, day and page',async()=>{
  let accepted=false;
  const p=mount(demoPage({showModal:({success})=>success({confirm:accepted})}));
  await p.onShow();await p.change(event({action:'approve',index:0}));assert.equal(p.data.v.count,3);
  accepted=true;await p.change(event({action:'approve',index:0}));assert.equal(p.data.v.count,2);
  await p.select(event({tab:'members'}));await p.page(event({step:1}));assert.equal(p.data.v.page,2);
  p.type({detail:{value:'0017'}});await p.search();assert.equal(p.data.v.rows[0].state,'granted');
  await p.filter({detail:{value:'1'}});assert.equal(p.data.v.count,0);
  await p.select(event({tab:'log'}));await p.date({detail:{value:'2000-01-01'}});assert.equal(p.data.v.count,0);
  p.onHide();assert.equal(p.data.v,null);
});
test('hidden pages cannot approve after a late confirmation or render an old response',async()=>{
  const d=await demo(ops);let resolve,rendered=0;
  const c=ui.controller({...d,confirm:()=>new Promise(r=>{resolve=r}),render(){rendered++}});
  await c.refresh();const pending=c.act('approve',0);
  c.hide();resolve(true);await pending;
  assert.equal((await d.owner({action:'board'})).count,3);
  const old=c.refresh();c.hide();await old;
  assert.equal(rendered,1);assert.equal(c.current(),null);
});
test('stale approvals and read failure do not show false success',async()=>{
  const d=await demo(ops);let down=false,message;
  const c=ui.controller({owner:x=>down?Promise.reject(Error()):d.owner(x),
    confirm:()=>true,render:(_,m)=>{message=m}});
  await c.refresh();const {id,version}=c.current().rows[0];
  await d.owner({action:'refuse',id,version});await c.act('approve',0);
  assert.match(message,/状态已变化/);
  down=true;await c.refresh();assert.equal(c.current(),null);assert.match(message,/无法读取/);
});
test('resolved applications do not send obsolete pending reminders',async()=>{
  const store=ops.memory(),host=ops.create({store});
  await host.owner({action:'resume',version:0});
  const {ticket}=await host.guest('g1')({action:'request'});
  await host.owner({action:'approve',id:'g1',version:ticket});
  assert.equal((await host.notifier({action:'claim',key:ticket})).stage,'inactive');
  const {rows}=await host.owner({action:'board',tab:'notices'});
  assert.equal(rows[0].notice,'closed');
});
