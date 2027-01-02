// Private, request-driven host for ONE supervised acceptance. No client router,
// deployment entry, timer job, credential discovery, implicit fetch or reset path.
import {randomBytes,createHash} from 'node:crypto';
import {initialRow,accessPrincipal,currentGrant} from './guest_entry_access.js';
import {store} from './guest_entry_access_store.js';
import {attendedTransport} from './guest_entry_lock.mjs';

const gate='attended_gate';
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const positive=n=>Number.isSafeInteger(n)&&n>0;
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
function check(value){if(!value)throw Error()}
const refused=()=>({stage:'inactive'});
const unknown=()=>({stage:'uncertain',frozen:true});
const terminal=['not_sent','failed','unlocked','uncertain'];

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
  function nowAfter(min){
    const n=clock();
    check(positive(n)&&n>=min&&n<end);
    return n;
  }
  async function permitted(tx,who){
    const {control,version}=await currentGrant(tx,who,id,nowAfter(start));
    check(control.modeVersion===mode&&version===grant);
    // Write the same control document as revocation and pause to force a transaction conflict.
    const now=nowAfter(control.last);
    await tx.replace(control._id,{...control,last:now});
    return now;
  }
  async function read(tx){
    const row=await tx.get(gate);
    check(row?.type==='attended'&&row.binding===binding&&row.scope===scope&&
      row.id===id&&row.revision===grant&&positive(row.confirmed)&&row.confirmed>=start&&row.confirmed<end);
    return row;
  }
  function within(row,now){
    check(now>=row.confirmed&&now-row.confirmed<90000);
    if(row.stage!=='ready')check(positive(row.click)&&row.click>=row.confirmed&&
      now-row.click>=3000&&now-row.click<15000);
  }

  async function confirm(context,decision){
    try{
      const who=principal(context);
      check(who.owner&&decision?.id===id&&decision.version===grant&&
        decision.inPerson===true&&decision.closed===true&&decision.locked===true);
      return await repo.atomic(async tx=>{
        check(await tx.get(gate)===null);
        const confirmed=await permitted(tx,who);
        await tx.insert(gate,{type:'attended',binding,scope,id,revision:grant,confirmed,stage:'ready'});
        return {stage:'ready'};
      });
    }catch{return refused()}
  }
  async function begin(context){
    try{
      const who=principal(context);
      check(!who.owner);
      const ticket=randomBytes(32).toString('hex');
      return await repo.atomic(async tx=>{
        const row=await read(tx);
        check(row.stage==='ready');
        const click=await permitted(tx,who);
        within(row,click);
        await tx.replace(gate,{...row,stage:'sampling',click,attempt:digest(ticket)});
        return {stage:'sampling',ticket};
      });
    }catch{return refused()}
  }

  async function record(attempt,kind){
    // Only the invocation which durably finalized the result may notify the owner.
    // A lost commit reply, process exit or failed notification never reopens the gate.
    let event;
    try{
      event=await repo.atomic(async tx=>{
        const row=await read(tx),time=clock();
        check(row.stage==='reserved'&&row.attempt===attempt&&terminal.includes(kind)&&
          positive(time)&&time>=row.reserved);
        await tx.replace(gate,{...row,stage:kind,time,notice:'sending'});
        return Object.freeze({source:'dispatch',scope,id,revision:grant,kind,time});
      });
    }catch{return unknown()}
    let notice='unknown',timer;
    try{
      const receipt=await Promise.race([notifyOwner(null,event),
        new Promise(resolve=>{timer=setTimeout(resolve,3000)})]);
      if(receipt==='sent'||receipt==='failed')notice=receipt;
    }catch{/* delivery is independent of the device result */}finally{clearTimeout(timer)}
    try{
      await repo.atomic(async tx=>{
        const row=await read(tx);
        check(row.stage===kind&&row.time===event.time&&row.attempt===attempt&&row.notice==='sending');
        await tx.replace(gate,{...row,notice});
      });
    }catch{/* stale 'sending' is displayed as unknown */}
    return {stage:kind,frozen:true};
  }

  async function finish(context,ticket){
    let who,attempt,reservation;
    try{
      who=principal(context);
      check(!who.owner&&hex(ticket));
      attempt=digest(ticket);
      reservation=await repo.atomic(async tx=>{
        const row=await read(tx);
        check(row.stage==='sampling'&&row.attempt===attempt);
        const reserved=await permitted(tx,who);
        within(row,reserved);
        await tx.replace(gate,{...row,stage:'reserved',reserved});
        return {reserved,click:row.click};
      });
    }catch{return refused()}

    // Never resume a reservation in another invocation, even if no POST was observed.
    const expected=Object.freeze({source:'onsite',binding,attempt,id,revision:grant,door,
      inPerson:true,closed:true,locked:true,blePassed:true,deviceReady:true,riderIdle:true});
    let checked,deadline;
    async function boundedRequest(url,init){
      // Guard both header and body waits, including a transport ignoring cancellation.
      const at=nowAfter(checked);
      check(at<deadline);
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
        id,revision:grant,issuedAt:reservation.click}),
      active:async()=>{
        let timer,witness;
        try{
          witness=await Promise.race([readWitness({binding,attempt,id,revision:grant,door}),
            new Promise(resolve=>{timer=setTimeout(resolve,3000)})]);
        }finally{clearTimeout(timer)}
        check(Object.entries(expected).every(([k,v])=>witness?.[k]===v));
        const at=witness.at;
        check(positive(at)&&at>=reservation.click+3000);
        const row=await repo.atomic(async tx=>{
          const current=await read(tx);
          check(current.stage==='reserved'&&current.attempt===attempt&&
            current.click===reservation.click&&current.reserved===reservation.reserved);
          const now=await permitted(tx,who);
          within(current,now);
          check(now>=at&&now>=current.reserved&&now-at<3000);
          return {...current,checked:now};
        });
        checked=nowAfter(row.checked);
        deadline=Math.min(end,row.click+15000,row.confirmed+90000,at+3000);
        return checked<deadline;
      },
      // Store the result after the transport returns, never retry on a report failure.
      report:async()=>({status:'pending'})
    });
    try{
      const result=await send();
      return await record(attempt,result.attempted?result.status:'not_sent');
    }catch{return record(attempt,'uncertain')}
  }

  async function status(context){
    try{
      const who=principal(context);
      check(who.owner);
      const row=await read(repo);
      if(row.stage==='reserved')return unknown();
      if(terminal.includes(row.stage))return {stage:row.stage,frozen:true,
        notice:['sent','failed'].includes(row.notice)?row.notice:'unknown'};
      check(['ready','sampling'].includes(row.stage));
      const current=await currentGrant(repo,who,id,clock());
      const now=clock();
      if(!positive(now)||now<row.confirmed||now>=end||current.control.modeVersion!==mode||
        current.version!==grant||now-row.confirmed>=90000||
        row.stage==='sampling'&&(!positive(row.click)||now<row.click||now-row.click>=15000))
        return {stage:'expired',frozen:true};
      return {stage:row.stage};
    }catch{return refused()}
  }
  return Object.freeze({confirm,begin,finish,status});
}
