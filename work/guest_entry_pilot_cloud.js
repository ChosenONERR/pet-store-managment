'use strict';
const cloud=require('wx-server-sdk');
const {authorize}=require('./guest_entry_trial/service');
cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
const binding={appid:process.env.PILOT_APP,env:process.env.PILOT_ENV,owner:process.env.PILOT_OWNER,
  testerBatch:process.env.PILOT_BATCH||'',testers:[process.env.PILOT_TESTER]};
exports.main=async(input,context)=>{
  const deny={pilot:true,stage:'denied',code:'SYSTEM'};
  try {
    const wx=cloud.getWXContext();
    const api={getWXContext:()=>wx,database:()=>cloud.database()};
    const action=input?.action==='arm'?'dashboard':
      ['unlock','refreshSignal','signalReady'].includes(input?.action)?'status':input?.action;
    const caller=authorize({...input,action},context,api,binding);
    if(!caller.event)return {pilot:true,...caller};
    if(input.action==='simulate'||input.pilotVersion!==2)return deny;
    const {data:[row]}=await api.database().collection('guest_pilot_state_v1')
      .where({_id:'attended_v2'}).get();
    if(!Number.isSafeInteger(row?.start)||row.start<=0)return {pilot:true,stage:'paused'};
    const {createPilot,pilotConfig}=await import('./guest_entry_pilot.mjs');
    const config=pilotConfig(binding,row.start,3600000);
    if(Date.now()<config.start||Date.now()>=config.end)return {pilot:true,stage:'paused'};
    return await createPilot({enabled:true,relay:true,config,cloud:api})(input,context);
  } catch {return deny}
};
