'use strict';
// Inject the mini program's cloud object only in an approved integration.
// This module never opens a device, changes a route or starts work on import.
function accessClient({cloud,env,display,schedule=setTimeout,cancel=clearTimeout}){
  let generation=0,visible=false,snapshot=null,timer=null,step=0;
  const delays=[2500,5000,10000,15000];
  const unavailable=()=>({stage:'unavailable'});
  async function call(action,params={}){
    if(!env||typeof env!=='string')return unavailable();
    try{
      const {result:r}=await cloud.callFunction({
        name:'guest_access',config:{env},data:{...params,action,accessVersion:1}
      });
      if(r?.accessVersion!==1||typeof r.stage!=='string')return unavailable();
      return r;
    }catch{return unavailable()}
  }
  function clear(){
    if(timer!==null)cancel(timer);
    timer=null;
  }
  function hide(){
    generation++;visible=false;clear();snapshot=null;
  }
  async function change(action,params){
    if(!visible)return;
    clear();
    const seq=++generation;
    snapshot=null;
    const r=await call(action,params);
    if(!visible||seq!==generation)return;
    if(r.stage==='waiting'&&!(Number.isSafeInteger(r.remaining)&&r.remaining>0&&r.remaining<=300000&&
      Number.isSafeInteger(r.ticket)&&r.ticket>0)){
      display(unavailable());return;
    }
    snapshot=r;
    if(r.stage==='waiting'&&step<23){
      const delay=Math.min(delays[Math.min(step++,delays.length-1)],r.remaining);
      timer=schedule(()=>{
        if(visible&&generation===seq)return change('enter');
      },delay);
    }else if(r.stage!=='waiting')step=0;
    display({...r});
    return r;
  }
  return {
    show(){visible=true;step=0;return change('enter')},
    hide,
    request(){
      if(snapshot?.stage==='new'){
        const {version,modeVersion}=snapshot;
        return change('request',{version,modeVersion});
      }
    },
    withdraw(){
      if(snapshot?.stage==='waiting')return change('cancel',{ticket:snapshot.ticket});
    },
    // Owner actions are explicit and re-authorized by the server on every call.
    list(tab,{filter,id,date,before}={}){
      const query={tab};
      for(const [key,value] of Object.entries({filter,id,date,before})){
        if(value!==undefined&&value!==null&&value!=='')query[key]=value;
      }
      return call('list',query);
    },
    decide(action,{id,version}={}){
      if(!['approve','refuse','block','unblock','revoke'].includes(action))return Promise.resolve({stage:'denied'});
      return call(action,{id,version});
    },
    pause(){return call('pause')},
    resume(version){return call('resume',{version})}
  };
}
module.exports={accessClient};
