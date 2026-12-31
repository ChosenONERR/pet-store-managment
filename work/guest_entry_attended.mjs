// One attended owner test, separate from every rehearsal and customer route.
import {createHash} from 'node:crypto';
import {open,stat} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {attendedTransport} from './guest_entry_lock.mjs';

const mark=new URL('../outputs/guest_entry_once_20261231.json',import.meta.url);
const ui=fileURLToPath(new URL('./guest_entry_attended.ps1',import.meta.url));
const routes=new Set(['oauth2/token','v3/lock/detail','v3/gateway/listByLock',
  'v3/gateway/detail','v3/lock/queryOpenState']);
const digest=(s,alg='sha256')=>createHash(alg).update(s,'utf8').digest('hex');

async function readPlatform(route,fields) {
  if(!routes.has(route)) throw Error();
  const auth=route==='oauth2/token';
  const q=new URLSearchParams(fields);
  const url='https://cnapi.ttlock.com/'+route;
  const response=await fetch(auth?url:url+'?'+q,{
    method:auth?'POST':'GET',body:auth?q:undefined,redirect:'error',signal:AbortSignal.timeout(7000)
  });
  if(!response.ok) throw Error();
  const data=await response.json();
  if(!data || typeof data!=='object' || Array.isArray(data) ||
    (data.errcode!==undefined && String(data.errcode)!=='0')) throw Error();
  return data;
}

async function reserve() {
  const file=await open(mark,'wx',0o600);
  try {
    await file.writeFile(JSON.stringify({reserved:true,at:new Date().toISOString()}));
    await file.sync();
  } finally { await file.close(); }
}

export async function prepare(input,{pin,expires,now=Date.now,read=readPlatform}) {
  const [clientId,clientSecret,account,pwd,id]=input;
  if(!/^[a-f0-9]{64}$/.test(pin) || !Number.isSafeInteger(expires) ||
     expires<=now() || expires-now()>900000 || !/^[1-9]\d{0,13}$/.test(id) ||
     input.length!==5 || !input.every(v=>typeof v==='string' && v.trim())) throw Error('input');
  const username=/^1[3-9]\d{9}$/.test(account)?'+86'+account:account;
  const {access_token:accessToken}=await read('oauth2/token',
    {clientId,clientSecret,username,password:digest(pwd,'md5')});
  if(typeof accessToken!=='string'||!accessToken.trim())throw Error('auth');
  const fields=()=>({clientId,accessToken,lockId:id,date:now()});
  const detail=await read('v3/lock/detail',fields());
  const mac=String(detail.lockMac).replace(/[:-]/g,'').toUpperCase();
  if(String(detail.lockId)!==id || !/^[A-F0-9]{12}$/.test(mac) ||
     digest(id+':'+mac)!==pin)throw Error('device');
  const {list}=await read('v3/gateway/listByLock',fields());
  if(!Array.isArray(list)||list.length!==1||!/^[1-9]\d*$/.test(list[0]?.gatewayId))throw Error('gateway');
  const gatewayId=String(list[0].gatewayId);
  const gw=await read('v3/gateway/detail',{clientId,accessToken,gatewayId,date:now()});
  if(String(gw.gatewayId)!==gatewayId||String(gw.gatewayVersion)!=='2'||
     String(gw.isOnline)!=='1')throw Error('gateway');
  const locked=async()=>String((await read('v3/lock/queryOpenState',fields())).state)==='0';
  if(!await locked())throw Error('state');
  const issued=now();
  const deadline=Math.min(expires,issued+15000);
  let used=false;
  return async function confirm(button,{claimOnce=reserve,request,active=()=>true}={}) {
    if(used) return 'blocked';
    used=true;
    const fresh=()=>active()===true && now()>=issued && now()<deadline;
    if(button!=='CONFIRM_ONCE'||!fresh())return 'blocked';
    const send=attendedTransport({enabled:true,lockId:Number(id),clientId,accessToken,now,request,
      claim:async lockId=>{
        if(!fresh() || !await locked() || !fresh())return null;
        await claimOnce();
        return {source:'attended-owner',scope:'owner-device-test',id:null,lockId,
          issuedAt:issued,approved:true,reserved:true,revision:1};
      },active:fresh,report:async()=>({status:'local-only'})});
    const result=await send();
    return result.attempted?result.status:'blocked';
  };
}

export async function startSession(pin,expires) {
  if(process.platform!=='win32' || process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0' ||
     !Number.isSafeInteger(expires)||expires<=Date.now()||expires-Date.now()>900000) throw Error();
  try { await stat(mark); throw Error(); } catch(e) { if(e.code!=='ENOENT')throw Error(); }
  const proc=spawn('C:/Windows/System32/WindowsPowerShell/v1.0/powershell.exe',
    ['-NoProfile','-NonInteractive','-STA','-File',ui],
    {windowsHide:false,stdio:['pipe','pipe','ignore']});
  const lines=createInterface({input:proc.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
  let running=true;
  proc.on('exit',()=>{running=false});
  proc.stdin.on('error',()=>{running=false});
  proc.on('error',()=>{running=false});
  const send=value=>{if(running)proc.stdin.write(value+'\n')};
  const step=async()=>{const line=await lines.next();if(line.done)throw Error();return line.value};
  let phase='start';
  try {
    send('ATTENDED_LOCAL');
    if(await step()!=='READY')throw Error();
    console.log('本机核对窗口已启动。未发开锁指令。');
    phase='input';
    const raw=await step();
    if(raw==='CANCEL')return;
    const inputs=JSON.parse(raw);
    if(!Array.isArray(inputs))throw Error();
    phase='check';
    const confirm=await prepare(inputs,{pin,expires,read:async(route,fields)=>{
      phase=route;
      return readPlatform(route,fields);
    }});
    inputs.fill('');
    phase='confirm';
    send('MATCH');
    const button=await step();
    phase='final';
    const status=await confirm(button,{active:()=>running&&proc.exitCode===null&&proc.stdin.writable});
    console.log('现场流程状态：'+status);
    send(status);
  } catch {
    const code={
      'oauth2/token':'AUTH','v3/lock/detail':'TARGET','v3/gateway/listByLock':'GATEWAY',
      'v3/gateway/detail':'GATEWAY','v3/lock/queryOpenState':'STATE'
    }[phase]||'STOP';
    console.log('中止，阶段：'+code);
    send(code);
  } finally {proc.stdin.end(); }
}
