import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {mkdtemp,writeFile} from 'node:fs/promises';
import {database} from './test_guest_entry_access_db.mjs';
import {directPackage} from './guest_entry_direct_build.mjs';

const files=await directPackage();
const root=await mkdtemp(join(tmpdir(),'guest_dispatch_test_'));
for(const [name,text] of files)await writeFile(join(root,name),text,{flag:'wx'});
const {directService}=await import(pathToFileURL(join(root,'guest_entry_direct.mjs')));
const hash=x=>createHash('sha256').update(x).digest('hex');
const appId='cli_example',openId='ou_store_owner',env='xingban-pet-'+'x'.repeat(17);
const recipientPin=hash(JSON.stringify([appId,openId]));
const key='notice_smoke_01',created=1800000000000;
const config={env,appId,openId,appSecret:'synthetic',recipientPin};
const input={action:'directSmoke',proof:'ab'.repeat(32)};
function fixture(){
  const db=database({_id:key,type:'direct_test',created,proof:hash(input.proof),
    scope:hash(JSON.stringify([env,key,recipientPin])),status:'pending'});
  const calls=[];
  const f={db,calls,now:created,wx:{ENV:env},result:{code:0,data:{message_id:'mock'}}};
  const bind=table=>({...table,collection:name=>{
    assert.equal(name,'guest_dispatch_v1');return table.collection('guest_access_v1');
  }});
  const cloud={getWXContext:()=>f.wx,database:opts=>{
    const sdk=db.sdk(opts);
    return {...bind(sdk),startTransaction:async()=>bind(await sdk.startTransaction())};
  }};
  const request=async(url,init)=>{
    calls.push({url,...init,body:JSON.parse(init.body)});
    if(url.endsWith('/internal'))return {status:200,json:async()=>({code:0,expire:7200,tenant_access_token:'mock'})};
    if(f.timeout)throw Error('private response error');
    return {status:200,json:async()=>f.result};
  };
  f.send=(event=input,context={},cfg=config)=>directService({cloud,config:cfg,request,clock:()=>f.now})(event,context);
  return f;
}
test('whitelist contains one server entry, no lock, preview or user token lookup',()=>{
  assert.equal(files.size,6);
  const all=[...files.values()].join('\n');
  assert.doesNotMatch(all,/guest_access_v1|ttlock|guest_entry_lock|guest_entry_access\.js|child_process|user_access_token|synthetic|console\./);
  assert.deepEqual([...new Set(all.match(/https:\/\/[a-z.]+/g))],['https://open.feishu.cn']);
});
test('configuration check never sends a message, returns a credential or consumes the slot',async()=>{
  const f=fixture();
  assert.deepEqual(await f.send({action:'check'}),{status:'inactive'});
  assert.deepEqual(await f.send({action:'check'},{},{...config,appSecret:'synthetic-local-example'}),{status:'ready'});
  assert.equal(f.calls.length,0);assert.equal(f.db.counters.reads,0);
});
test('two cold invocations race, one fixed private message, no sensitive receipt data',async()=>{
  const f=fixture();
  await Promise.all([f.send(),f.send()]);
  assert.equal(f.db.rows()[0].status,'sent');
  assert.equal((await f.send()).status,'inactive');assert.equal(f.calls.length,2);
  const second=f.calls[1];assert.equal(second.redirect,'error');
  assert.equal(second.url,'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=open_id');
  assert.equal(second.body.receive_id,openId);
  assert.match(JSON.parse(second.body.content).text,/^【无锁直发测试】/);
  assert.doesNotMatch(JSON.stringify(f.db.rows()),/proof|synthetic|mock|ou_store_owner/);
});
test('denies arbitrary content, recipient, source, stale proof, wrong app and public callers',async()=>{
  const f=fixture();
  for(const extra of [{action:'send'},{proof:'b'.repeat(64)},{text:'bad'},{openId:'bad'},{kind:'request'}])
    assert.equal((await f.send({...input,...extra})).status,'inactive');
  for(const wx of [{APPID:'other'},{OPENID:'owner'},{ENV:'other'}]){
    f.wx=wx;assert.equal((await f.send()).status,'inactive');
  }
  f.wx={};assert.equal((await f.send(input,{environment:{WX_OPENID:'any'}})).status,'inactive');
  await f.send(input,{},{...config,appId:'cli_wrong'});
  f.now+=120000;assert.equal((await f.send()).status,'inactive');
  assert.equal(f.calls.length,0);assert.equal(f.db.counters.writes,0);
});
test('lost claim reply spends slot without sending and lost final receipt never resends',async()=>{
  for(const phase of [1,2]){
    const f=fixture();f.db.fault.lost=phase;
    assert.equal((await f.send()).status,'unconfirmed');
    assert.equal((await f.send()).status,'inactive');
    assert.equal(f.calls.length,phase===1?0:2);
  }
});
test('API rejection and ambiguous delivery are terminal',async()=>{
  for(const [result,expected] of [[{code:123},'failed'],[{code:0},'unknown'],[null,'unknown']]){
    const f=fixture();f.result=result;f.timeout=!result;
    assert.equal((await f.send()).status,expected);
    assert.equal((await f.send()).status,'inactive');
    assert.equal(f.calls.length,2);
  }
});
