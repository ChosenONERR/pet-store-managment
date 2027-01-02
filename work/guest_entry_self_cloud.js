'use strict';
const {randomBytes,createHash}=require('node:crypto');
const {authorize,createTrial}=require('./guest_entry_trial/service');
const {createGuestPolicy}=require('./guest_entry_policy');
const {guestNotice}=require('./guest_entry_notice');
const collection='guest_trial_state_v1', id='self_v1';
const hex=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value);
const denied={stage:'denied',code:'SYSTEM'};
const readyUntil=v=>v.deadline??(v.approvedAt??v.since)+300000;
const timing={scanMs:3000,readyUntil};
function encode(config,rev,state) {
  const payload=JSON.stringify(state);
  const checksum=createHash('sha256').update(JSON.stringify([id,config.env,config.appid,
    config.owner,config.testerBatch,config.testers,rev,payload])).digest('hex');
  return {rev,payload,checksum};
}

// Administrator-only initialization. No code path in main creates or resets a row.
function initialRow(config) {
  const snapshot=createTrial({createGuestPolicy,guestNotice}).snapshot();
  if(snapshot.policy.enabled||snapshot.users.length)throw Error();
  return {_id:id,...encode(config,0,{salt:randomBytes(16).toString('hex'),target:null,snapshot})};
}
function readState(config,row) {
  if(row._id!==id||!Number.isSafeInteger(row.rev)||row.rev<0||row.rev>=Number.MAX_SAFE_INTEGER||
    typeof row.payload!=='string'||row.payload.length>32768)throw Error();
  const state=JSON.parse(row.payload);
  const {snapshot:s,salt,target}=state;
  if(encode(config,row.rev,state).checksum!==row.checksum||!/^[a-f0-9]{32}$/.test(salt)||
    (target===null?s.policy.enabled:!hex(target))||s.users.length>1||
    s.users.some(([slot,u])=>slot!==0||u.id!=='g1'||(u.visit&&u.visit.number!==s.sequence))||
    !Number.isSafeInteger(s.sequence)||s.history.length>60||s.notices.length>10||
    Object.keys(s.policy.members).some(k=>k!=='g1'))throw Error();
  return state;
}

function evaluate(state,caller,input,time) {
  const {event}=caller, action=event.action;
  const prev=state.snapshot.users[0]?.[1].visit;
  const run=createTrial({createGuestPolicy,guestNotice,now:()=>time,
    snapshot:state.snapshot,pilotTiming:timing});
  if(action==='resume'&&!state.target&&!hex(input.digest))return denied;
  if(action==='resume'&&state.target&&input.digest!==undefined)return denied;
  if(action==='observe'&&prev?.stage==='scan'&&
      (time-prev.since>=15000||time>=readyUntil(prev)))return {stage:'expired'};
  if(action==='simulate'&&prev?.stage==='ready'&&time-prev.since>=12000){
    const check=run.evaluate({...caller,event:{action:'status',ticket:event.ticket}});
    return check.stage==='ready'?{stage:'recheck'}:check;
  }
  // A refreshed sample can replace the visit but never extend its confirmation window.
  const keepUntil=prev?.stage==='ready'?readyUntil(prev):prev?.deadline;
  const reply=run.evaluate(caller);
  state.snapshot=run.snapshot();
  const visit=state.snapshot.users[0]?.[1].visit;
  if(reply.stage==='owner'){
    if(action==='resume'&&!state.target&&!reply.paused)state.target=input.digest;
    const {members,version,paused,history}=reply;
    return {stage:'owner',members,version,paused,history:history.slice(0,5),
      configured:!!state.target,...(!state.target?{salt:state.salt}:{})};
  }
  if(reply.stage==='scan'&&action==='begin'){
    if(keepUntil>time)visit.deadline=keepUntil;
    reply.remaining=Math.min(15000,readyUntil(visit)-time);
    reply.salt=state.salt;
    reply.digest=state.target;
  }
  if(reply.stage==='ready')reply.fresh=Math.max(0,visit.since+12000-time);
  return reply;
}

function service({cloud,config,now=Date.now}) {
  return async(input,context)=>{
    const response=value=>({selfVersion:1,...value});
    try {
      if(input?.selfVersion!==1||!config.testerBatch||!Array.isArray(config.testers)||
          config.testers.length!==1||!['enter','begin','observe','request','status','cancel','simulate',
          'dashboard','resume','pause','approve','refuse','revoke','block','unblock'].includes(input.action))
        return response(denied);
      const auth=action=>authorize({...input,action},context,cloud,config);
      // Both roles scan the same preview. The verified WeChat account chooses the page.
      let caller=auth(input.action==='enter'?'dashboard':input.action);
      if(input.action==='enter'&&caller.code==='ROLE')caller=auth('begin');
      if(!caller.event)return response(caller);
      const table=cloud.database().collection(collection);
      for(let i=0;i<4;i++){
        const {data:[row]}=await table.where({_id:id}).get();
        const state=readState(config,row);
        const result=evaluate(state,caller,input,now());
        if(['denied','stale'].includes(result.stage))return response(result);
        const next=encode(config,row.rev+1,state);
        if(next.payload===row.payload)return response(result);
        const {stats}=await table.where({_id:id,rev:row.rev,checksum:row.checksum}).update({data:next});
        if(stats.updated===1)return response(result);
        if(stats.updated!==0)break;
      }
    }catch{/* No SDK payloads in logs or responses. */}
    return response(denied);
  };
}
module.exports={service,initialRow,readState,collection,id};
