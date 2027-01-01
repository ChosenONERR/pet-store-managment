// Local pilot only. Importing or running this file never starts a test.
import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createServer} from 'node:net';
import {readFile} from 'node:fs/promises';
import {createInterface} from 'node:readline';
import {resolve} from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {cli as lark} from '../agent/notify_storefront_owner.mjs';
import {createOwnerNotifier} from './guest_entry_lark.mjs';
import {initialPilot,pilotConfig,createPilot,pilotInspection} from './guest_entry_pilot.mjs';
import {connectPilotStore} from './guest_entry_runtime/pilot_store.mjs';

const table='guest_pilot_state_v1',id='attended_v2';
const hash=(s,alg='sha256')=>createHash(alg).update(s).digest('hex');
function check(v){if(!v)throw Error('pilot stopped')}

function checkEmpty(old) {
  const empty=JSON.parse(old.payload);
  check(old._id===id&&old.rev===0&&
    empty.snapshot.policy.enabled===false&&empty.receipt===null&&empty.arm===null&&
    empty.snapshot.policy.revision===1&&!empty.snapshot.policy.recent.length&&
    !Object.keys(empty.snapshot.policy.members).length&&!empty.snapshot.users.length&&
    !empty.snapshot.history.length&&!empty.snapshot.notices.length&&empty.snapshot.sequence===0);
}

export function unusedPilotFilter(old) {
  check(old.start===0);
  checkEmpty(old);
  return {_id:id,start:0,rev:0,binding:old.binding};
}

// This permit covers only the interrupted, still-paused 1 January session.
const originalStart=1798787695672;
export function verifyPausedPilot(row,now,expectedBinding) {
  check(row.start===originalStart&&Number.isSafeInteger(now)&&now>=originalStart&&
    now<originalStart+3600000&&/^[a-f0-9]{64}$/.test(row.binding)&&row.binding===expectedBinding);
  checkEmpty(row);
}

export async function pilotHost(shelf,recover=false) {
  const {storeCloud}=await import(pathToFileURL(resolve(shelf,'storefront/v2/checkout_p5_store_db.mjs')));
  const {pair,api,cli}=await storeCloud();
  const binding={appid:pair.appid,env:pair.env,owner:pair.owner,testerBatch:pair.identityBatch,testers:[pair.guest]};
  const owner=JSON.parse(await readFile(new URL('../agent/state/lark_user_identity.json',import.meta.url)));
  const store=await connectPilotStore(pair.env,shelf);
  async function read() {
    const row=await store.read();
    const c=pilotConfig(binding,row.start,3600000);
    check(Number.isSafeInteger(row.rev)&&row.rev>=0&&row.binding===hash(JSON.stringify(
      [id,c.env,c.appid,c.owner,c.testerBatch,c.testers,c.target,c.start,c.end,row.rev,row.payload])));
    return row;
  }
  const [acl,profile,fn,old]=await Promise.all([api('DescribeDatabaseACL',{CollectionName:table}),
    lark(['auth','status','--verify','--json']),cli('api','scf','GetFunction','--body',
      JSON.stringify({FunctionName:'guest_pilot',Namespace:pair.env,ShowCode:'TRUE'})),read()]);
  const vars=Object.fromEntries(fn.Environment.Variables.map(v=>[v.Key,v.Value]));
  check(acl.AclTag==='ADMINONLY'&&fn.Status==='Active'&&!fn.Triggers?.length&&
    vars.PILOT_APP===binding.appid&&vars.PILOT_ENV===binding.env&&vars.PILOT_OWNER===binding.owner&&
    vars.PILOT_BATCH===binding.testerBatch&&vars.PILOT_TESTER===binding.testers[0]);
  const normalize=s=>s.replaceAll('\r\n','\n').trim();
  check(normalize(fn.CodeInfo)===normalize(await readFile(new URL('./guest_entry_pilot_cloud.js',import.meta.url),'utf8')));
  check(profile.ok!==false&&profile.identities?.bot&&profile.appId===owner.app_id&&
    owner.open_id&&profile.identities.user?.openId===owner.open_id);
  if(recover)verifyPausedPilot(old,Date.now(),old.binding);
  const filter=recover?null:unusedPilotFilter(old);
  const {deliver}=createOwnerNotifier({enabled:true,owner:async()=>owner});
  return {read,save:store.save,binding,deliver,filter,initialBinding:old.binding};
}

// No persistent credential channel: redirected form input only, no command-line secrets.
async function form(recover) {
  const child=spawn('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
    ['-NoProfile','-NonInteractive','-STA','-File',fileURLToPath(new URL('./guest_entry_pilot_input.ps1',import.meta.url))],
    {stdio:['pipe','pipe','ignore'],windowsHide:false});
  child.stdin.on('error',()=>{});
  child.on('error',()=>{});
  child.stdin.end(recover?'PILOT_RECONNECT_V2\n':'PILOT_LOCAL_ONLY\n');
  return readPilotForm(createInterface({input:child.stdout,crlfDelay:Infinity}));
}

export async function readPilotForm(lines) {
  let ready=false;
  for await(const line of lines){
    if(!ready) {
      check(line==='READY');
      ready=true;
      continue;
    }
    const values=JSON.parse(line);
    check(Array.isArray(values)&&values.length===5&&values.every(v=>typeof v==='string'&&v.trim()));
    return values;
  }
  throw Error('cancelled');
}

const routes=new Set(['oauth2/token','v3/lock/detail','v3/gateway/listByLock',
  'v3/gateway/detail','v3/lock/queryOpenState']);
async function platform(route,fields) {
  check(routes.has(route));
  const auth=route==='oauth2/token',q=new URLSearchParams(fields);
  const r=await fetch('https://cnapi.ttlock.com/'+route+(auth?'':'?'+q),{
    method:auth?'POST':'GET',body:auth?q:undefined,signal:AbortSignal.timeout(5000),redirect:'error'});
  check(r.ok);
  const data=await r.json();
  check(data.errcode===undefined||String(data.errcode)==='0');
  return data;
}

export async function credentials(pin,values,read=platform) {
  const [clientId,clientSecret,user,password,id]=values;
  values.fill('');
  check(/^[1-9]\d{0,13}$/.test(id)&&/^[a-f0-9]{64}$/.test(pin));
  const username=/^1[3-9]\d{9}$/.test(user)?'+86'+user:user;
  const {access_token:accessToken}=await read('oauth2/token',
    {clientId,clientSecret,username,password:hash(password,'md5')});
  const inspect=pilotInspection({read,credential:async()=>({clientId,accessToken}),lockId:Number(id)});
  const device=await inspect();
  check(device.locked&&device.singleG2Online&&hash(id+':'+device.mac.replaceAll(':','').toUpperCase())===pin);
  return inspect;
}

// This is intentionally not a CLI. A new on-site permit AND local manual consent are required.
export async function runOnSite({shelf,pin,expires,permission,recover=false}={}) {
  check(process.platform==='win32'&&process.env.NODE_TLS_REJECT_UNAUTHORIZED!=='0'&&
    typeof recover==='boolean'&&permission===(recover?'ATTENDED_RECONNECT_V2':'ATTENDED_PILOT_ONCE')&&Number.isSafeInteger(expires)&&
    expires>Date.now()&&expires-Date.now()<=900000&&/^[a-f0-9]{64}$/.test(pin));
  const guard=createServer(socket=>socket.destroy());
  await new Promise((resolve,reject)=>{
    guard.once('error',reject);
    guard.listen('\\\\.\\pipe\\petstar-attended-v2',resolve);
  });
  try {return await attend(shelf,pin,expires,recover)}
  finally {guard.close()}
}

async function attend(shelf,pin,expires,recover) {
  const {read,save,binding,deliver,filter,initialBinding}=await pilotHost(shelf,recover);
  if(recover)expires=Math.min(expires,originalStart+3600000);
  check(Date.now()<expires);
  const values=await form(recover);
  check(Date.now()<expires);
  const inspect=await credentials(pin,values);
  check(Date.now()<expires);
  const config=pilotConfig(binding,recover?originalStart:Date.now(),3600000);
  if(recover) {
    const row=await read();
    verifyPausedPilot(row,Date.now(),initialBinding);
    check(Date.now()<expires);
  } else {
    const {_id,...data}=initialPilot(config);
    check(await save(filter,{...data,start:config.start}));
  }
  let cursor=1;
  console.log('本机已就绪。请店主在现场测试页手动开启。');
  while(Date.now()<config.end) {
    const row=await read();
    check(row.start===config.start);
    const state=JSON.parse(row.payload);
    const pending=state.snapshot.history.filter(e=>e.revision>cursor).reverse();
    for(const event of pending) {
      check(event.revision===cursor+1&&event.source==='rehearsal'&&event.kind!=='simulated'&&
        event.time>=config.start&&event.time<Date.now()+5000&&event.time<config.end);
      check((await deliver({...event,source:'owner-worker'})).status==='sent');
      cursor=event.revision;
    }
    if(state.receipt) {
      check(state.receipt.status==='queued');
      let first=row;
      const cloud={database:()=>({collection:name=>{
        check(name===table);
        return {where:q=>({
          async get(){const value=first||await read();first=null;return {data:[value]}},
          async update({data}){return {stats:{updated:await save(q,data)?1:0}}}
        })};
      }})};
      const run=createPilot({enabled:true,worker:true,config,cloud,devicePin:pin,
        inspect,notify:deliver,request:globalThis.fetch});
      const result=await run();
      console.log('本场已结束：'+result.stage+(result.noticeFailed?'，私聊未确认':''));
      return;
    }
    // Avoid multiplying idle reads when each query takes milliseconds.
    // Poll promptly once a guest is ready for the owner's confirmation.
    await delay(state.arm||state.snapshot.users[0]?.[1]?.visit?.stage==='ready'?350:2200);
  }
  console.log('本场已过期。');
}
