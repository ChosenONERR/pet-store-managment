// One no-device drill, restricted to the two platform identities. No admin bypass.
import {createHash} from 'node:crypto';
import {service,previewPrincipal} from './guest_entry_access.js';
import {store,collection} from './guest_entry_access_store.js';
import {dispatchFlow} from './guest_entry_dispatch_flow.mjs';
import {guestNotice} from './guest_entry_notice.js';

const id='g1';
const denied={stage:'denied'};
const actions=['view','resume','request','approve','confirm','begin','finish','revoke','pause'];
function check(ok){if(!ok)throw Error()}
export function demo({cloud,config,clock=Date.now,publish}){
  check(collection==='guest_dispatch_v1'&&config.preview===true);
  const access=service({cloud,config,clock});
  return async(event,context)=>{
    let who;
    try{who=previewPrincipal(cloud,config,context)}catch{return denied}
    try{
      const {action,version,ticket}=event;
      if(event.demoVersion!==(publish?2:1)||!actions.includes(action))return denied;
      const owner=who.owner;
      if(action!=='view'&&owner!==['resume','approve','confirm','revoke','pause'].includes(action))return denied;
      const repo=store(cloud.database({throwOnNotFound:false}));
      const invoke=(action,fields={})=>access({action,accessVersion:1,...fields},context);
      const view=await invoke('enter');
      if(['denied','unavailable'].includes(view.stage))return {stage:view.stage};
      const c=await repo.get('access_control');
      check(c?.scope===who.scope&&c.type==='control');
      const gate=await repo.get('attended_gate');
      if(gate)check(gate.scope===who.scope&&gate.type==='attended'&&gate.id===id);
      if(action==='pause')return {stage:(await invoke('pause')).stage};
      if(action==='resume'){
        if(c.version!==0||gate||version!==0)return denied;
        return {stage:(await invoke('resume',{version:0})).stage};
      }
      if(!c.enabled)return {stage:'paused',owner,initial:c.version===0,version:c.modeVersion};
      const link=await repo.get(id);
      if(link)check(link.scope===who.scope&&link.type==='link'&&(owner||who.subject===link.subject));
      const member=link?await repo.get(link.subject):null;
      if(link)check(member?.type==='member'&&member.id===id&&member.scope===who.scope);
      if(action==='request'){
        if(gate||view.stage!=='new'||version!==view.version)return denied;
        const result=await invoke('request',{version,modeVersion:view.modeVersion});
        if(publish&&result.stage==='waiting'&&result.version===c.version+1)
          await publish(repo,'request',result.version);
        return {stage:result.stage};
      }
      if(action==='approve'||action==='revoke'){
        if(!member||member.version!==version||action==='approve'&&gate)return denied;
        const result=await invoke(action,{id,version});
        if(publish&&action==='revoke'&&result.stage==='saved')await publish(repo,'revoke',c.version+1);
        return {stage:result.stage};
      }
      const grant=member?.version||0;
      if(member?.state!=='granted'){
        if(action!=='view')return denied;
        const waiting=member?.state==='waiting'&&member.until>clock()&&member.epoch===c.modeVersion;
        return {owner,stage:gate?'closed':waiting?'waiting':'new',version:grant};
      }
      const start=member.at,end=start+3600000;
      const binding=createHash('sha256').update(JSON.stringify([who.scope,id,grant,c.modeVersion,start])).digest('hex');
      const flow=dispatchFlow({repo,scope:who.scope,principal:()=>who,binding,start,end,id,grant,
        mode:c.modeVersion,clock,execute:async({verify})=>{
          try{await verify(clock());return 'simulated'}catch{return 'not_sent'}
        },
        notifyOwner:async(_,event)=>{
          if(event.kind!=='simulated')return 'failed';
          if(publish)return publish(repo,'simulated',event.revision);
          const text='【无锁演练】'+guestNotice(event);
          await repo.atomic(tx=>tx.insert('demo_notice',{type:'preview',scope:who.scope,
            revision:event.revision,at:event.time,text}));
          return 'preview';
        }});
      if(action==='confirm'){
        if(version!==grant||gate)return denied;
        // Synthetic conditions only in this isolated exercise.
        return flow.confirm(context,{id,version,inPerson:true,closed:true,locked:true});
      }
      if(action==='begin')return flow.begin(context);
      if(action==='finish')return flow.finish(context,ticket);
      if(action!=='view')return denied;
      let stage='granted',preview=false;
      if(gate){
        check(gate.binding===binding);
        const status=owner?await flow.status(context):null;
        stage=status?.stage||gate.stage;
        if(stage==='reserved')stage='uncertain';
        if(!owner&&['ready','sampling'].includes(stage)&&
          (clock()>=end||clock()-gate.confirmed>=90000||stage==='sampling'&&clock()-gate.click>=15000))
          stage='expired';
        preview=status?.notice==='preview';
        if(publish&&owner)return {owner,version:grant,stage,notice:status.notice};
      }
      return {owner,version:grant,stage,preview};
    }catch{return {stage:'unavailable'}}
  };
}
