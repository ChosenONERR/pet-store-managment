import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {setImmediate as flush} from 'node:timers/promises';
import {preview} from './guest_entry_access_preview.mjs';
import {database} from './test_guest_entry_access_db.mjs';
import {page} from './guest_entry_access_preview.js';
import {initialRow,service} from './guest_entry_access.js';
const hash=s=>createHash('sha256').update(s).digest('hex');
const appid='wx'+'a'.repeat(16),env='xingban-pet-'+'b'.repeat(17),batch='ce'.repeat(16);
const identity=user=>hash([appid,env,user].join(':'));
const config={preview:true,appid,env,batch,tester:hash(batch+identity('visitor')),owner:identity('owner'),secret:'60'.repeat(32)};
const event=(key,pos)=>({currentTarget:{dataset:{key,pos}}});
function phone(db,user){
  const backend=service({config,cloud:{database:db.sdk,getWXContext:()=>({APPID:appid,ENV:env,OPENID:user})}});
  const view=page({showModal:o=>o.success({confirm:true}),cloud:{async callFunction({name,data}){
    assert.equal(name,'guest_access');
    return {result:await backend(data,{environment:{WX_APPID:appid,WX_OPENID:user}})};
  }}},env);
  view.setData=x=>Object.assign(view.data,x);
  view.onLoad();return view;
}
test('preview template is standalone and carries no lock, notification or user credentials',async()=>{
  const files=await preview({appid,env});
  assert.equal(files.size,8);
  assert.deepEqual(JSON.parse(files.get('mini/app.json')).pages,['access']);
  assert.doesNotMatch([...files.values()].join(''),/ACCESS_SECRET|guest_trial|guest_guard|guest_tap|ttlock|wx\.request|\.database\(|[a-f0-9]{32}/);
});
test('phone switch, cloud-backed approval, returning visitor, withdrawal of privilege and pause',async t=>{
  const db=database(initialRow(config)),a=phone(db,'owner'),b=phone(db,'visitor'),other=phone(db,'other');
  t.after(()=>[a,b,other].forEach(p=>p.onUnload()));
  await other.onShow();assert.equal(other.data.stage,'denied');
  await a.onShow();await flush();assert.equal(a.data.enabled,false);
  await a.manage(event('resume'));assert.equal(a.data.enabled,true);
  a.onHide();await b.onShow();assert.equal(b.data.stage,'new');
  await b.guestTap();assert.equal(b.data.stage,'waiting');const n=b.data.number;b.onHide();
  await a.onShow();await flush();assert.equal(a.data.rows[0].name,n);
  await a.manage(event('approve',0));assert.equal(a.data.rows[0].state,'granted');
  await b.onShow();assert.equal(b.data.stage,'granted');b.onHide();
  await a.manage(event('revoke',0));await b.onShow();assert.equal(b.data.stage,'new');
  await a.manage(event('pause'));assert.equal(a.data.enabled,false);
  await b.refresh();assert.equal(b.data.stage,'paused');
  await a.navigate({currentTarget:{dataset:{tab:'log'}}});assert.equal(a.data.rows[0].kind,'pause');
});
