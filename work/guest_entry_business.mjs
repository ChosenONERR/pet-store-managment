import {createHash,randomBytes} from 'node:crypto';
import {store,collection} from './guest_entry_access_store.js';

export const digest=value=>createHash('sha256').update(value).digest('hex');
const hex=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const keys=['request','simulated','revoke','timeout'];
const fresh=(now,at)=>Number.isSafeInteger(now)&&Number.isSafeInteger(at)&&at>0&&now>=at&&now-at<15000;
function check(ok){if(!ok)throw Error()}

// The two functions independently check durable business data, never phone display text.
async function evidence(tx,kind,revision,now){
  check(keys.includes(kind)&&Number.isSafeInteger(revision)&&revision>0);
  const c=await tx.get('access_control');
  check(c?.type==='control'&&hex(c.scope));
  if(kind==='timeout'){
    const r=await tx.get('fault');
    check(revision===1&&r?.type==='fault'&&r.scope===c.scope&&r.stage==='frozen'&&
      r.attempts===1&&r.outcome==='timeout'&&r.delivery==='failed'&&fresh(now,r.at));
    return {scope:c.scope,time:r.at};
  }
  check(c.enabled===true&&c.modeVersion===1&&c.version===revision);
  const link=await tx.get('g1');
  check(link?.scope===c.scope&&link.type==='link'&&hex(link.subject));
  const member=await tx.get(link.subject);
  check(member?.type==='member'&&member.id==='g1'&&member.version===revision&&
    member.scope===c.scope&&member.epoch===1);
  if(kind==='simulated'){
    const g=await tx.get('attended_gate');
    check(g?.stage==='simulated'&&g.type==='attended'&&g.scope===c.scope&&g.revision===revision&&
      g.id==='g1'&&member.state==='granted'&&fresh(now,g.time));
    return {scope:c.scope,time:g.time};
  }
  const event=await tx.get('e'+revision);
  check(event?.type==='event'&&event.kind===kind&&event.version===revision&&event.id==='g1'&&
    event.scope===c.scope&&fresh(now,event.at)&&member.at===event.at&&
    member.state===(kind==='request'?'waiting':'new'));
  return {scope:c.scope,time:event.at};
}

export function publisher(cloud,clock=Date.now){
  return async(repo,kind,revision)=>{
    const proof=randomBytes(32).toString('hex');
    try{
      const accepted=await repo.atomic(async tx=>{
        const e=await evidence(tx,kind,revision,clock());
        const key='mail_'+kind;
        if(await tx.get(key))return false;
        await tx.insert(key,{type:'outbox',...e,kind,revision,proof:digest(proof),status:'pending'});
        return true;
      });
      if(!accepted)return 'unknown';
      const response=await cloud.callFunction({name:'guest_notice',data:{action:'business02',kind,proof}});
      const status=response?.result?.status;
      return ['sent','failed'].includes(status)?status:'unknown';
    }catch{return 'unknown'}
  };
}

export function receiver({cloud,notify,clock=Date.now}){
  check(collection==='guest_dispatch_v1');
  return async event=>{
    const denied={status:'inactive'};
    // Cloud fault injection has no path to the Feishu adapter.
    if(event?.action==='reject02'&&hex(event.proof)){
      try{
        const repo=store(cloud.database({throwOnNotFound:false}));
        return await repo.atomic(async tx=>{
          const r=await tx.get('fault');
          if(r?.type!=='fault'||r.stage!=='reserved'||r.probe!==digest(event.proof)||
            !fresh(clock(),r.claimed))return denied;
          const {probe,...row}=r;
          await tx.replace('fault',{...row,rejected:true});
          return {status:'failed'};
        });
      }catch{return denied}
    }
    if(event?.action!=='business02'||!keys.includes(event.kind)||!hex(event.proof))return denied;
    const {kind,proof}=event,key='mail_'+kind;
    let repo,claim;
    try{
      repo=store(cloud.database({throwOnNotFound:false}));
      claim=await repo.atomic(async tx=>{
        const row=await tx.get(key);
        if(row?.status!=='pending'||row.type!=='outbox'||row.kind!==kind||row.proof!==digest(proof))return null;
        const now=clock(),e=await evidence(tx,kind,row.revision,now);
        check(e.scope===row.scope&&e.time===row.time);
        const {_id,revision,scope,time}=row;
        await tx.replace(key,{_id,type:'outbox',revision,scope,time,kind,status:'sending',claimed:now});
        return {source:'business',kind,id:'g1',revision,scope,time};
      });
      if(!claim)return denied;
    }catch{return denied}
    let status='unknown';
    try{
      const sent=await notify(claim);
      if(sent==='sent'||sent==='failed')status=sent;
    }catch{/* no retry */}
    try{
      await repo.atomic(async tx=>{
        const row=await tx.get(key);
        check(row?.status==='sending'&&row.scope===claim.scope&&row.kind===kind&&row.revision===claim.revision);
        await tx.replace(key,{...row,status,completed:clock()});
      });
      return {status};
    }catch{return {status:'unknown'}}
  };
}
