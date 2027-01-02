'use strict';
// Synthetic visitors and a virtual clock. No I/O.
async function guestOpsDemo(ops){
  let offset=-600000,serial=100;
  const clock=()=>Date.now()+offset;
  const store=ops.memory();
  const host=ops.create({clock,store,alertAt:100});
  const {owner,guest,notifier,device}=host;
  async function deliver({key,action},status='sent'){
    const claim=await notifier({action:'claim',key,manual:action==='retry'});
    if(claim.stage!=='sending')return claim;
    return notifier({action:'ack',key,delivery:claim.delivery,status});
  }
  async function apply(id){
    const r=await guest(id)({action:'request'});
    if(r.stage==='waiting')await deliver({key:r.ticket});
    return r;
  }
  async function arrive(id,outcome){
    const r=await guest(id)({action:'begin'});
    if(r.stage!=='scan')return r;
    offset+=4000;
    const result=await device({action:'reserve',id,key:r.key,checkedAt:clock(),ble:true,
      presence:outcome!=='missing',closed:true,locked:true,online:true});
    if(result.stage!=='reserved')return result;
    const {attempt}=result;
    if(outcome==='timeout'){
      offset+=5000;
      await owner({action:'board'});
      return {stage:'uncertain',attempt};
    }
    const final=await device({action:'resolve',id,attempt,outcome});
    return {...final,attempt};
  }
  await owner({action:'resume',version:0});
  await deliver({key:1});
  for(const id of ['g44','g5','g8','g11','g13','g20','g21','g32','g36']){
    offset+=18000;
    const {ticket:version}=await apply(id);
    await owner({action:id==='g44'?'block':'approve',id,version});
  }
  for(const [id,outcome] of [['g5','acknowledged'],['g8','failed'],['g11','acknowledged']]){
    offset+=20000;
    const {attempt}=await arrive(id,outcome);
    const last=(await owner({action:'board',tab:'notices'})).rows[0];
    await deliver(last,outcome==='failed'?'failed':'sent');
    if(outcome==='acknowledged')await owner({action:'checked',attempt,closed:true,locked:true});
  }
  offset=-85000;await apply('g17');
  offset=-34000;await apply('g28');
  offset=-9000;await apply('g39');offset=0;
  async function choices(){
    return Object.values((await store.read()).people).filter(p=>p.state==='granted')
      .sort((a,b)=>b.version-a.version).map(p=>({key:p.id,label:ops.number(p.id)}));
  }
  return {owner,deliver,arrive,apply:()=>apply('g'+(++serial)),clock,choices};
}
if(typeof module!=='undefined')module.exports=guestOpsDemo;
