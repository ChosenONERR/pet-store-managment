// Shared state transitions. No device adapters, routes or credential discovery.
import {randomBytes,createHash} from 'node:crypto';
import {currentGrant} from './guest_entry_access.js';
const gate='attended_gate';
const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const positive=n=>Number.isSafeInteger(n)&&n>0;
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
function check(value){if(!value)throw Error()}
const refused=()=>({stage:'inactive'});
const unknown=()=>({stage:'uncertain',frozen:true});
const terminal=['simulated','not_sent','failed','unlocked','uncertain'];

export function dispatchFlow({repo,principal,scope,binding,start,end,id,grant,mode,clock,notifyOwner,execute}){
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
        new Promise(resolve=>{timer=setTimeout(resolve,kind==='simulated'?7500:3000)})]);
      if(receipt==='sent'||receipt==='failed'||(kind==='simulated'&&receipt==='preview'))notice=receipt;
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

    // The adapter only gets a final permission check for this reservation.
    async function verify(at){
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
      const checked=nowAfter(row.checked);
      const deadline=Math.min(end,row.click+15000,row.confirmed+90000,at+3000);
      check(checked<deadline);
      return {checked,deadline};
    }
    let outcome;
    try{
      outcome=await execute({binding,attempt,id,grant,click:reservation.click,verify});
      check(terminal.includes(outcome));
    }catch{outcome='uncertain'}
    return record(attempt,outcome);
  }

  async function status(context){
    try{
      const who=principal(context);
      check(who.owner);
      const row=await read(repo);
      if(row.stage==='reserved')return unknown();
      if(terminal.includes(row.stage))return {stage:row.stage,frozen:true,
        notice:['sent','failed','preview'].includes(row.notice)?row.notice:'unknown'};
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
