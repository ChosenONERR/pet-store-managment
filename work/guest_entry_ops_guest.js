'use strict';
// Local adapter for the original one-tap page. No wx instance or real scanner is passed.
// Only the simulator supplies site evidence and a receipt, separately from phone data.
const {tapPage}=require('./guest_entry_tap_phone');
function simulatedGuest({host,id,scan,site,receipt}){
  const visitor=host.guest(id);
  let pending=null,session=0;
  async function route(data,epoch){
    if(data.tapVersion!==1)return {stage:'denied'};
    const {action,ticket}=data;
    if(['enter','request','cancel'].includes(action)){
      const r=await visitor({action,ticket});
      if(['acknowledged','uncertain','reserved','busy'].includes(r.stage))
        return {stage:'paused',message:'上次进店仍待店主核实，请勿重复开门。'};
      return r;
    }
    if(action==='begin'){
      const r=await visitor({action});
      if(r.stage!=='scan')return r;
      if(epoch!==session){
        await visitor({action:'leave',key:r.key});
        return {stage:'expired'};
      }
      pending=r.key;
      return {stage:'scan',ticket:r.key,digest:'offline',salt:'offline'};
    }
    if(action!=='observe'||data.observed!==true||!pending||ticket!==pending)return {stage:'denied'};
    const facts=await site({id,key:ticket});
    if(epoch!==session||pending!==ticket)return {stage:'expired'};
    pending=null;
    const r=await host.device({action:'reserve',id,key:ticket,ble:true,
      checkedAt:facts?.checkedAt,presence:facts?.presence,locked:facts?.locked,closed:facts?.closed,online:facts?.online});
    if(r.stage!=='reserved')return {stage:'paused',message:'未通过本次核验，请联系店主。'};
    let outcome='uncertain';
    try{outcome=await receipt({id,attempt:r.attempt})}catch{/* no retry */}
    const result=await host.device({action:'resolve',id,attempt:r.attempt,outcome});
    if(result.stage==='acknowledged')return {stage:'done'};
    return {stage:'paused',message:result.stage==='failed'?'模拟开门失败，请联系店主。':'结果待核实，请勿重复开门。'};
  }
  const fake={cloud:{async callFunction({data}){
    return {result:{tapVersion:1,...await route(data,session)}};
  }}};
  async function leave(){
    const key=pending;pending=null;
    if(key)await visitor({action:'leave',key});
  }
  const page=tapPage(fake,'offline',null,(_wx,_r,_sha,finish)=>{
    const cancel=scan(async value=>{
      if(value.error||!Number.isFinite(value.median)||value.median< -80||value.median>=0)await leave();
      return finish(value);
    });
    return ()=>cancel?.();
  });
  const hide=page.onHide;
  page.onHide=function(){
    session++;hide.call(this);
    return leave();
  };
  return page;
}
module.exports={simulatedGuest};
