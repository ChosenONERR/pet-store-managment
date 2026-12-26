import {snapshots,scope,shelfFor,triggerName} from "./checkout_p5_retail.mjs";
import {storeTimer} from "./checkout_p5_store_access.mjs";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);
export function bindStore(cloud,cfg,bind,forward){
  const current=snapshots(cloud,cfg);
  let previous,handle;
  return async(event,context)=>{
    const tick=event?.Type==="Timer"&&event.TriggerName===triggerName;
    const wx=cloud.getWXContext();
    if(event?.check==="retail_locked"&&!wx?.OPENID&&!wx?.APPID&&!event.userInfo&&!cfg.live&&
       cfg.policy.audience==="pair"&&(process.env.TCB_ENV||process.env.SCF_NAMESPACE)===cfg.policy.env){
      const batch=await current(),policy=scope(cfg,batch),shelf=shelfFor(batch,cfg.labels);
      await bind({cloud,policy,pair:cfg.pair,shelf,forward});
      return {locked:true,revision:batch.revision,count:shelf.labels.length};
    }
    if(tick){
      if(wx?.OPENID||wx?.APPID||event.userInfo||event.action||
        (process.env.TCB_ENV||process.env.SCF_NAMESPACE)!==cfg.policy.env)return {denied:true};
      if(!cfg.live||cfg.policy.audience!=="customers")return {locked:true};
    }else if(!wx?.OPENID||wx.ENV!==cfg.policy.env)return {denied:true};
    const batch=await current(),policy=scope(cfg,batch);
    if(tick){
      return storeTimer({cloud,policy,triggerName,forward:async request=>{
        const reply=await require("@cloudbase/js-sdk").init({env:policy.env,endPointMode:"GATEWAY"}).callFunction({
          name:"petstar-pay-2zyv7xbn-demo-scfweb",method:"POST",
          header:{"X-Tcb-Webfn":"true","Content-Type":"application/json"},
          data:{_action:"store_timer",request}
        },undefined,{timeout:15000,retryOptions:{retries:0}});
        return {...reply,requestId:reply.requestID??reply.requestId};
      }})(event);
    }
    if(previous!==batch){
      const next=await bind({cloud,policy,pair:cfg.pair,shelf:shelfFor(batch,cfg.labels),forward});
      previous=batch;handle=next;
    }
    return handle(event,context);
  };
}
