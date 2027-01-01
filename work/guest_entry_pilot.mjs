// Isolated attended acceptance only. No CLI, config discovery, migrations or default network.
import {createHash} from 'node:crypto';
import trial from './guest_entry_trial/service.js';
import policy from './guest_entry_policy.js';
import notice from './guest_entry_notice.js';

const hash=value=>createHash('sha256').update(value).digest('hex');
const key='attended_v5';
const rejected={stage:'denied',code:'SYSTEM'};
const scanMs=3000, signalMs=12000, actionMs=300000, executionMs=15000;
const deadline=arm=>arm.time+actionMs;
const fresh=(t,start,end)=>Number.isSafeInteger(t)&&t>=start&&t<end;
const options=(config,now)=>({config,now,...policy,...notice});
const ticket=v=>hash(v.seed).slice(0,32);

// The host supplies a fresh, server-only credential and the same fixed read
// routes as the on-site check. An old screenshot is never a live preflight.
export function pilotInspection({read,credential,lockId,now=Date.now}) {
  return async()=>{
    if(!Number.isSafeInteger(lockId)||lockId<=0)throw Error();
    const {clientId,accessToken}=await credential();
    if(![clientId,accessToken].every(v=>typeof v==='string'&&v.trim()))throw Error();
    async function query(route,params={lockId}) {
      const data=await read('v3/'+route,{clientId,accessToken,...params,date:now()});
      if(!data||typeof data!=='object'||Array.isArray(data)||
         data.errcode!==undefined && String(data.errcode)!=='0')throw Error();
      return data;
    }
    const [detail,{list}]=await Promise.all([query('lock/detail'),query('gateway/listByLock')]);
    if(String(detail.lockId)!==String(lockId))throw Error();
    if(!Array.isArray(list)||list.length!==1||!/^[1-9]\d*$/.test(list[0]?.gatewayId))throw Error();
    const gatewayId=String(list[0].gatewayId);
    const [gateway,{state}]=await Promise.all([query('gateway/detail',{gatewayId}),query('lock/queryOpenState')]);
    if(String(gateway.gatewayId)!==gatewayId||String(gateway.gatewayVersion)!=='2'||
       String(gateway.isOnline)!=='1')throw Error();
    return {lockId,mac:detail.lockMac,clientId,accessToken,singleG2Online:true,locked:String(state)==='0'};
  };
}

function encode(c,rev,state) {
  const payload=JSON.stringify(state);
  if(payload.length>32768) throw Error();
  const binding=hash(JSON.stringify([key,c.env,c.appid,c.owner,c.testerBatch,c.testers,
    c.target,c.start,c.end,rev,payload]));
  return {rev,payload,binding};
}

// For offline setup only. Runtime code never initializes or resets a missing row.
export function initialPilot(config) {
  if(!/^[a-f0-9]{64}$/.test(config.target)||!Number.isSafeInteger(config.start)||
     !Number.isSafeInteger(config.end)||config.end<=config.start||config.end-config.start>3600000||
     !/^[a-f0-9]{32}$/.test(config.testerBatch)||config.testers.length!==1) throw Error();
  const snapshot=trial.createTrial(options(config,()=>config.start)).snapshot();
  return {_id:key,...encode(config,0,{snapshot,arm:null,receipt:null})};
}

export function pilotConfig(binding,start,duration=900000) {
  if(!Number.isSafeInteger(start)||start<0||![900000,3600000].includes(duration))throw Error();
  return {...binding,start,end:start+duration,target:hash('attended:'+binding.testerBatch+':'+start)};
}

export function createPilot({enabled=false,config,cloud,inspect,notify,request,now=Date.now,
    waitForClock=ms=>new Promise(resolve=>setTimeout(resolve,ms)),
    relay=false,worker=false,devicePin=config?.target}) {
  const live=()=>enabled===true && fresh(now(),config.start,config.end);
  const deps=relay===true&&!worker || [inspect,notify,request].every(fn=>typeof fn==='function');
  const table=()=>cloud.database().collection('guest_pilot_state_v1');
  async function read() {
    const {data:[row]}=await table().where({_id:key}).get();
    if((relay||worker)&&row.start!==config.start)throw Error();
    if(row._id!==key||!Number.isSafeInteger(row.rev)||row.rev<0||row.rev>=Number.MAX_SAFE_INTEGER||
       typeof row.payload!=='string'||row.payload.length>32768)throw Error();
    const state=JSON.parse(row.payload);
    if(encode(config,row.rev,state).binding!==row.binding)throw Error();
    return {rev:row.rev,state};
  }
  async function save(rev,state) {
    const data=encode(config,rev+1,state);
    const {stats}=await table().where({_id:key,rev,...(relay||worker?{start:config.start}:{})}).update({data});
    return stats.updated===1;
  }
  async function inform(event) {
    try {return (await notify({...event,source:'owner-worker'}))?.status==='sent'}
    catch {return false}
  }

  async function handle(input,context) {
    if(!deps||!live()||!config.testerBatch||config.testers.length!==1||
       config.end-config.start>3600000||!Number.isSafeInteger(config.end)||
       !Number.isSafeInteger(config.start)||!Object.hasOwn(input,'action')||
       ['simulate','__proto__'].includes(input.action)||
       ['lockId','scope','approved','reserved','enabled','rehearsal','source','session','receipt']
         .some(k=>Object.hasOwn(input,k)))return rejected;
    const arm=input.action==='arm', open=input.action==='unlock';
    const refresh=input.action==='refreshSignal', observed=input.action==='signalReady';
    const caller=trial.authorize({...input,action:arm?'dashboard':open||refresh||observed?'status':input.action},
      context,cloud,config);
    if(!caller.event)return caller;
    for(let i=0;i<4;i++) {
      const {rev,state}=await read();
      if(!live())return {stage:'paused'};
      const time=now();
      if(relay && state.receipt && !caller.owner) {
        const r=state.receipt;
        if(caller.event.action!=='status'||caller.event.ticket!==hash('result:'+r.revision+':'+config.start+':'+config.testerBatch))
          return {stage:'finished'};
        if(['reserved','queued'].includes(r.status))
          return time<r.until+10000?{stage:'pending',ticket:caller.event.ticket}:{stage:'uncertain'};
        if(r.status==='not_sent'&&r.notification==='pending'&&time<r.until+15000)
          return {stage:r.status,reason:notice.noSendReason(r.reason),noticePending:true,ticket:caller.event.ticket};
        return {stage:r.status,reason:r.status==='not_sent'?notice.noSendReason(r.reason):'',
          noticeFailed:r.notification!=='sent'};
      }
      const before=JSON.stringify(state);
      const prior=state.snapshot.policy.revision;
      const pilotTiming={scanMs,resumeGuest:true,readyUntil:v=>{
        if(state.receipt?.status==='queued')return state.receipt.until;
        return state.arm?.visit===v.number?deadline(state.arm):(v.approvedAt??v.since)+actionMs;
      }};
      const run=trial.createTrial({...options(config,()=>time),snapshot:state.snapshot,pilotTiming});
      const result=run.evaluate(caller);
      if(['denied','stale'].includes(result.stage))return result;
      const snapshot=state.snapshot=run.snapshot();
      const visit=snapshot.users[0]?.[1].visit;
      const ready=visit?.stage==='ready' && snapshot.policy.enabled &&
        snapshot.policy.members.g1==='granted' && (!state.receipt||state.receipt.status==='queued');
      if(!ready || state.arm && state.arm.visit!==visit.number)state.arm=null;
      if(ready&&state.arm&&caller.event.action==='mine')delete state.arm.check;
      if(!state.receipt && state.arm && !fresh(time,state.arm.time,deadline(state.arm))) {
        state.arm=null;
        snapshot.users[0][1].visit=null;
        if(!await save(rev,state))continue;
        if(caller.owner)continue;
        return {stage:'expired'};
      }
      if(arm) {
        if(!caller.owner||!ready||state.arm||state.receipt||input.id!=='g1'||input.version!==snapshot.version||
           input.request!==hash(visit.seed+":"+rev))return {stage:'stale'};
        state.arm={visit:visit.number,time,revision:rev+1};
      }
      if((open||refresh||observed) && result.stage==='ready') {
        if(!ready||!state.arm||input.ticket!==ticket(visit)||input.confirm!==hash(visit.seed+":"+state.arm.revision))return {stage:'expired'};
        const signal=state.arm.signalAt??visit.since;
        if(observed) {
          const check=state.arm.check;
          if(!check||input.challenge!==hash(visit.seed+':check:'+check.rev)||input.observed!==true||
             !fresh(time,check.start+scanMs,check.start+15000))return {stage:'expired'};
          delete state.arm.check;
          delete visit.requireSignal;
          state.arm.signalAt=time;
        } else if(refresh||visit.requireSignal||state.arm.check||!fresh(time,signal,signal+signalMs)) {
          state.arm.check={start:time,rev:rev+1};
          if(!await save(rev,state))continue;
          return {stage:'rescan',ticket:ticket(visit),confirm:input.confirm,
            challenge:hash(visit.seed+':check:'+(rev+1)),remaining:Math.min(config.end,deadline(state.arm))-time};
        }
      }
      if(open && result.stage==='ready') {
        if(relay) {
          state.receipt={status:'queued',revision:rev+1,notification:'pending',submitted:time,
            until:Math.min(config.end,time+executionMs)};
          if(!await save(rev,state))return {stage:'unconfirmed'};
          return {stage:'pending',ticket:hash('result:'+state.receipt.revision+':'+config.start+':'+config.testerBatch)};
        }
        return dispatch(rev,state,time);
      }
      if(result.stage==='owner') {
        const member=result.members[0];
        if(ready && !state.arm && !state.receipt) member.armRequest=hash(visit.seed+":"+(before===JSON.stringify(state)?rev:rev+1));
        result.armed=!!state.arm;
        result.receipt=state.receipt?.status||'';
        if(result.receipt==='not_sent')result.reason=notice.noSendReason(state.receipt.reason);
        if(['queued','reserved'].includes(result.receipt)&&time>=state.receipt.until+10000)result.receipt='uncertain';
        result.notification=state.receipt?.notification||'';
        result.notices=[];
      } else if(state.receipt) {
        return {stage:['reserved','uncertain'].includes(state.receipt.status)?'uncertain':'finished'};
      } else if(result.stage==='ready') {
        if(!state.arm)result.stage='onsite';
        else {
          result.confirm=hash(visit.seed+":"+state.arm.revision);
          result.remaining=Math.min(config.end,deadline(state.arm))-time;
          result.signalRemaining=visit.requireSignal||state.arm.check?0:Math.max(0,(state.arm.signalAt??visit.since)+signalMs-time);
        }
      }
      if(before===JSON.stringify(state))return result;
      if(!await save(rev,state))continue;
      const event=snapshot.history[0];
      if(!relay && event && event.revision>prior)result.noticeFailed=!await inform(event);
      return result;
    }
    return rejected;
  }

  async function dispatch(rev,state,submitted,cancelled=false) {
    if(relay)throw Error();
    const {attendedTransport}=await import('./guest_entry_lock.mjs');
    const until=Math.min(config.end,submitted+executionMs);
    const current=()=>live()&&fresh(now(),submitted,until);
    const reserved=rev+1;
    const queued=state.receipt?.revision;
    let latest={rev,state},claimed=false,reason='guard';
    const timings={queueMs:now()-submitted};
    async function timed(key,op) {
      const start=now();
      try {return await op()} finally {timings[key]=now()-start}
    }
    // Write only our own reservation, or atomically cancel a still-unclaimed
    // queue item. Never infer non-delivery from somebody else's reservation.
    async function finish(status,notified) {
      const skipped=status==='not_sent';
      if(skipped&&!claimed&&!queued)return {stage:'unavailable'};
      const matches=r=>claimed?r?.claim===reserved&&r.status==='reserved':
        r?.revision===queued&&r.status==='queued';
      const code=now()<submitted?'clock':current()?reason:'timeout';
      for(let i=0;i<4;i++) {
        if(i)latest=await read();
        const receipt=latest.state.receipt;
        if(!matches(receipt))return {stage:'unconfirmed'};
        Object.assign(receipt,{status,timings,notification:skipped?'pending':notified?'sent':'failed'});
        if(skipped)receipt.reason=code;
        if(!await save(latest.rev,latest.state))continue;
        if(!skipped)return {stage:status,noticeFailed:!notified,timings};
        const sent=await inform({kind:'not_sent',id:'g1',revision:latest.rev+1,time:now(),reason:code});
        latest.rev++;
        for(let j=0;j<4;j++) {
          if(j)latest=await read();
          const r=latest.state.receipt;
          if(r?.revision!==receipt.revision||r.status!=='not_sent')break;
          r.notification=sent?'sent':'failed';
          if(await save(latest.rev,latest.state))return {stage:status,reason:code,noticeFailed:!sent,timings};
        }
        return {stage:status,reason:code,noticeFailed:true,timings};
      }
      return {stage:'uncertain'};
    }
    // A fast read can reach this host just before its clock reaches the
    // server's timestamp. Wait once, never move either end of the window.
    if(worker&&!cancelled&&timings.queueMs<0&&timings.queueMs>=-500){
      await timed('clockWaitMs',()=>waitForClock(10-timings.queueMs));
    }
    if(cancelled||!current()) {
      reason='changed';
      return finish('not_sent');
    }
    // Trusted server preflight only. No device fields come from WeChat.
    let device;
    reason='precheck';
    try {device=await timed('inspectMs',inspect)}catch{return finish('not_sent')}
    if(!device)return finish('not_sent');
    const {lockId,clientId,accessToken,mac}=device;
    if(!Number.isSafeInteger(lockId)||lockId<=0||typeof mac!=='string'||!/^([A-F0-9]{2}:){5}[A-F0-9]{2}$/i.test(mac)||
       hash(lockId+':'+mac.replaceAll(':','').toUpperCase())!==devicePin||
       device.singleG2Online!==true||device.locked!==true||!current())return finish('not_sent');
    reason='guard';
    const active=async()=>{
      reason='read';
      latest=await timed('verifyMs',read);
      reason='changed';
      const {snapshot,receipt}=latest.state;
      return latest.rev===reserved && receipt?.status==='reserved' && receipt.claim===reserved &&
        snapshot.policy.enabled && snapshot.policy.members.g1==='granted' && current();
    };
    const send=attendedTransport({enabled:true,lockId,clientId,accessToken,now,active,
      request:async(...args)=>{
        timings.dispatchMs=now()-submitted;
        return request(...args);
      },
      claim:async()=>{
        if(!current())return null;
        const next=structuredClone(state);
        next.arm=null;
        next.snapshot.users[0][1].visit=null;
        next.receipt={...state.receipt,status:'reserved',revision:queued??reserved,
          claim:reserved,notification:'pending'};
        claimed=await timed('claimMs',()=>save(rev,next));
        if(!claimed)return null;
        latest={rev:reserved,state:next};
        return {source:'attended-owner',id:'g1',lockId,approved:true,reserved:true,
          issuedAt:submitted,revision:reserved};
      },
      report:async event=>{
        timings.responseMs=now()-submitted;
        return {status:await inform(event)?'sent':'failed'};
      }});
    const result=await send();
    return result.attempted?finish(result.status,result.notified):finish('not_sent');
  }

  if(worker) return async()=>{
    if(!live()||relay||!deps)throw Error();
    const {rev,state}=await read();
    const {snapshot,receipt,arm}=state;
    const visit=snapshot.users[0]?.[1].visit;
    if(receipt?.status!=='queued'||!Number.isSafeInteger(receipt.submitted))return {stage:'inactive'};
    const cancelled=receipt.revision!==rev||!arm||!snapshot.policy.enabled||
       snapshot.policy.members.g1!=='granted'||visit?.stage!=='ready'||arm.visit!==visit.number||
       !fresh(receipt.submitted,arm.time,deadline(arm))||
       !fresh(receipt.submitted,arm.signalAt??visit.since,(arm.signalAt??visit.since)+signalMs)||
       receipt.until!==Math.min(config.end,receipt.submitted+executionMs);
    return dispatch(rev,state,receipt.submitted,cancelled);
  };
  return async(input,context)=>{
    let result;
    try {result=await handle(input,context)}
    catch {result=input?.action==='unlock'?{stage:'unconfirmed'}:rejected}
    return {...result,pilot:true};
  };
}
