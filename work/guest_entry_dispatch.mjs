// Private, request-driven host for ONE supervised acceptance. No client router,
// deployment entry, timer job, credential discovery, implicit fetch or reset path.
import {createHash} from 'node:crypto';
import {initialRow,accessPrincipal} from './guest_entry_access.js';
import {store} from './guest_entry_access_store.js';
import {attendedTransport} from './guest_entry_lock.mjs';

import {dispatchFlow} from './guest_entry_dispatch_flow.mjs';
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const positive=n=>Number.isSafeInteger(n)&&n>0;
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
function check(value){if(!value)throw Error()}
export function supervisedService({cloud,config,session,device,readWitness,notifyOwner,clock=Date.now}){
  // Fixed independently reviewed session data, never copied from a phone request.
  const {batch,start,end,id,grant,mode,door,approved,isolated}=session;
  const {lockId,clientId,accessToken,request}=device;
  const identity=Object.freeze({...config});
  const {scope}=initialRow(identity);
  check(identity.preview===false&&approved===true&&isolated===true&&hex(batch)&&
    positive(start)&&positive(end)&&end>start&&end-start<=3600000&&
    typeof id==='string'&&/^g[1-9][0-9]{0,7}$/.test(id)&&positive(grant)&&positive(mode)&&
    positive(lockId)&&[accessToken,clientId].every(s=>typeof s==='string'&&s.trim())&&
    door===digest([scope,clientId,lockId])&&
    [request,readWitness,notifyOwner,clock].every(x=>typeof x==='function'));
  const binding=digest([batch,scope,start,end,door,id,grant,mode]);
  const repo=store(cloud.database({throwOnNotFound:false}));
  const principal=context=>accessPrincipal(cloud,identity,context);
  async function execute({attempt,click,verify}){
    // Never resume a reservation in another invocation, even if no POST was observed.
    const expected=Object.freeze({source:'onsite',binding,attempt,id,revision:grant,door,
      inPerson:true,closed:true,locked:true,blePassed:true,deviceReady:true,riderIdle:true});
    let checked,deadline;
    async function boundedRequest(url,init){
      // Guard both header and body waits, including a transport ignoring cancellation.
      const at=clock();
      check(positive(at)&&at>=checked&&at<deadline);
      let timer;
      try{
        const read=async()=>{
          const response=await request(url,init);
          check(response?.status===200);
          const body=await response.json(),received=clock();
          check(positive(received)&&received>=at&&received-at<5000&&!init.signal.aborted);
          return {status:200,json:async()=>body};
        };
        return await Promise.race([read(),new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(Error()),5000);
        })]);
      }finally{clearTimeout(timer)}
    }
    const send=attendedTransport({enabled:true,lockId,clientId,accessToken,request:boundedRequest,now:clock,
      claim:async()=>({source:'attended-owner',lockId,approved:true,reserved:true,
        id,revision:grant,issuedAt:click}),
      active:async()=>{
        let timer,witness;
        try{
          witness=await Promise.race([readWitness({binding,attempt,id,revision:grant,door}),
            new Promise(resolve=>{timer=setTimeout(resolve,3000)})]);
        }finally{clearTimeout(timer)}
        check(Object.entries(expected).every(([k,v])=>witness?.[k]===v));
        const at=witness.at;
        ({checked,deadline}=await verify(at));
        return true;
      },
      report:async()=>({status:'pending'})
    });
    const result=await send();
    return result.attempted?result.status:'not_sent';
  }
  return dispatchFlow({repo,principal,scope,binding,start,end,id,grant,mode,clock,notifyOwner,execute});
}
