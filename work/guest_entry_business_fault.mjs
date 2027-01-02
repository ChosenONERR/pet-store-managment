// Independent synthetic reservation. Neither the real member nor the guest gate is used here.
import {store,collection} from './guest_entry_access_store.js';
import {digest} from './guest_entry_business.mjs';
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));

export function faultTrial({cloud,publish,clock=Date.now}){
  if(collection!=='guest_dispatch_v1')throw Error();
  return async event=>{
    if(event?.action!=='fault02'||typeof event.proof!=='string'||!/^[0-9a-f]{64}$/.test(event.proof))
      return {stage:'inactive'};
    const repo=store(cloud.database({throwOnNotFound:false}));
    const proof=digest(event.proof);
    try{
      const ok=await repo.atomic(async tx=>{
        const c=await tx.get('access_control'),r=await tx.get('fault'),now=clock();
        if(c?.type!=='control'||c.enabled!==false||c.version!==0||r?.type!=='fault'||r.scope!==c.scope||
          r.proof!==proof||r.stage!=='pending'||!Number.isSafeInteger(r.start)||now<r.start||
          now-r.start>=120000)return false;
        await tx.replace('fault',{_id:'fault',type:'fault',scope:r.scope,start:r.start,
          stage:'reserved',attempts:1,claimed:now,probe:proof});
        return true;
      });
      if(!ok)return {stage:'inactive'};
      // A deliberately late success must never overwrite the first outcome.
      const late=wait(600).then(()=> 'late');
      const outcome=await Promise.race([late,wait(150).then(()=> 'timeout')]);
      if(outcome!=='timeout')throw Error();
      const probe=await cloud.callFunction({name:'guest_notice',data:{action:'reject02',proof:event.proof}});
      const delivery=probe?.result?.status;
      if(delivery!=='failed')throw Error();
      await repo.atomic(async tx=>{
        const row=await tx.get('fault');
        if(row?.stage!=='reserved'||row.attempts!==1||row.probe||row.rejected!==true)throw Error();
        await tx.replace('fault',{...row,stage:'frozen',outcome,delivery,at:clock()});
      });
      await late;
      const saved=await repo.atomic(tx=>tx.get('fault'));
      if(saved.stage!=='frozen'||saved.outcome!=='timeout')throw Error();
      const notice=await publish(repo,'timeout',1);
      return {stage:'frozen',notice};
    }catch{return {stage:'unconfirmed'}}
  };
}
