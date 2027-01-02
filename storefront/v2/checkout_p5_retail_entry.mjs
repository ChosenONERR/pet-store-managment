import {snapshots,scope,shelfFor,triggerName,retailPolicy} from "./checkout_p5_retail.mjs";
import {dueOrders} from "./checkout_p5_cart_order.mjs";
import {storeTimer} from "./checkout_p5_store_access.mjs";
import {createRequire} from "node:module";
const require=createRequire(import.meta.url);

async function noDueOrders(cloud,policy){
  // A failed or ambiguous probe must never suppress a payment or refund check.
  // Only the original private worker may claim work or change an order.
  if(policy.access!=="customers"||!/^[a-f0-9]{64}$/.test(policy.shopOwner))return false;
  try{
    const db=cloud.database({throwOnNotFound:false});
    const time=Date.now();
    const probe=status=>dueOrders(db,policy,status,time).field({_id:true}).limit(1).get();
    const results=await Promise.all([probe("pending"),probe("paid")]);
    return results.every(r=>Array.isArray(r?.data)&&r.data.length===0&&
      !r.code&&!r.errCode&&!r.error&&r.success!==false&&r.ok!==false&&
      (r.total===undefined||r.total===0));
  }catch{
    return false;
  }
}

async function forwardTimer(env,request){
  const reply=await require("@cloudbase/js-sdk").init({env,endPointMode:"GATEWAY"}).callFunction({
    name:"petstar-pay-2zyv7xbn-demo-scfweb",method:"POST",
    header:{"X-Tcb-Webfn":"true","Content-Type":"application/json"},
    data:{_action:"store_timer",request}
  },undefined,{timeout:15000,retryOptions:{retries:0}});
  return {...reply,requestId:reply.requestID??reply.requestId};
}

export function bindStore(cloud,cfg,bind,forward,sendTimer=forwardTimer){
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
      if(await noDueOrders(cloud,retailPolicy(cfg)))return {checked:0,attention:0,failed:0};
    }else if(!wx?.OPENID||wx.ENV!==cfg.policy.env)return {denied:true};
    const batch=await current(),policy=scope(cfg,batch);
    if(tick){
      return storeTimer({cloud,policy,triggerName,forward:request=>sendTimer(policy.env,request)})(event);
    }
    if(previous!==batch){
      const next=await bind({cloud,policy,pair:cfg.pair,shelf:shelfFor(batch,cfg.labels),forward});
      previous=batch;handle=next;
    }
    return handle(event,context);
  };
}
