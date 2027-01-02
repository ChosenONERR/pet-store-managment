// Only the local packager selects an audience or unlocks a role. No client switches.
import {sha,checkManifest} from "./cloud_catalog.mjs";
export const triggerName="RetailRecheck01";
export function checkBatch(data,config){
  const {raw,updatedAt,revision,root,images,allowed}=data;
  if(root!==config.root||typeof raw!=="string"||sha(raw)!==revision||
    !Number.isSafeInteger(updatedAt)||updatedAt<config.floor||updatedAt>Date.now()||
    !Array.isArray(allowed)||new Set(allowed).size!==allowed.length)throw Error("货架批次错误");
  const doc=JSON.parse(raw);
  if(doc.date!==new Date(updatedAt+28800000).toISOString().slice(0,10))throw Error("货架日期错误");
  for(const k of checkManifest(doc).keys())if(!/^[a-f0-9]{32}$/.test(images[k]))throw Error("缺图");
  return data;
}
export function snapshots(cloud,config){
  let batch,until=0,pending;
  return async ()=>{
    if(batch&&Date.now()<until)return batch;
    if(!pending)pending=(async()=>{
      const {fileContent}=await cloud.downloadFile({fileID:config.root+"/retail01/current.json"});
      const next=checkBatch(JSON.parse(fileContent.toString("utf8")),config);
      if(batch&&(next.updatedAt<batch.updatedAt||next.updatedAt===batch.updatedAt&&next.revision!==batch.revision))
        throw Error("禁止倒退");
      batch=next;
      until=Date.now()+30000;
      return batch;
    })().finally(()=>{pending=null;});
    return pending;
  };
}
export function retailPolicy(cfg){
  const {policy}=cfg;
  if(policy.edition!=="retail01"||policy.collection!=="checkout_p5_cart_store01"||
    !["pair","customers"].includes(policy.audience)||policy.maxAge!==108000000||
    policy.centSku||policy.ticketCampaign||policy.shopOwner!==cfg.pair.owner||
    cfg.pair.appid!==policy.appid||cfg.pair.env!==policy.env)throw Error("营业策略不符");
  return policy;
}
export function scope(cfg,batch){
  return {...retailPolicy(cfg),revision:batch.revision,updatedAt:batch.updatedAt};
}
export function shelfFor(batch,labels){
  const allowed=new Set(batch.allowed);
  return {revision:batch.revision,raw:batch.raw,updatedAt:batch.updatedAt,
    labels:labels.filter(l=>allowed.has(l.id))};
}

export async function paymentHost(cloud,cfg,merchant){
  const {storePayment}=await import("./checkout_p5_store_access.mjs");
  const {pickupReporter}=await import("./checkout_p5_pickup_report.mjs");
  const shipping=pickupReporter(cfg.policy,process.env.STORE_MINI_APP_SECRET);
  const current=snapshots(cloud,cfg),denied={denied:true};
  let previous,handler;
  return async packet=>{
    const action=packet?._action;
    if(action==="store_bill"||action==="store_daily_bill"){
      if(action==="store_daily_bill"&&(!cfg.live||cfg.policy.audience!=="customers"))return denied;
      const {audit,billHeaders}=await import("./checkout_p5_retail_bill.mjs");
      return audit({cloud,policy:cfg.policy,merchant:{...merchant,billHeaders}},packet.date,action==="store_daily_bill");
    }
    if(!["store_status","store_customer","store_timer","p5_notice"].includes(action))return denied;
    const batch=await current(),policy=scope(cfg,batch);
    const business=policy.audience==="customers"&&cfg.live===true;
    if(action==="store_status")return {locked:!business,retail:true,revision:batch.revision,at:batch.updatedAt};
    const event=packet.request;
    const customer=action==="store_customer"&&event?._action==="cart_customer";
    const timer=action==="store_timer"&&event?._action==="cart_timer";
    const notice=action==="p5_notice";
    if(!customer&&!timer&&!notice)return denied;
    if(!business){
      if(timer)return {locked:true};
      if(notice)return {code:"FAIL"};
      if(!["myOrders","shopOrders","myTickets"].includes(event.input?.action))return denied;
    }
    if(previous!==batch){
      const enabled=()=>business&&Date.now()-batch.updatedAt<policy.maxAge&&
        (policy.reportPickup!==true||shipping.enabled());
      const channel={...merchant,enabled,request:(url,options)=>{
        if(!business)throw Error("未开业");
        return merchant.request(url,options);
      }};
      handler=storePayment({cloud,pair:cfg.pair,policy,triggerName},{raw:batch.raw,merchant:channel,
        shipping:business&&policy.reportPickup===true?shipping:undefined,
        allowOrders:enabled,allowPickup:()=>business,allowRefund:()=>business});
      previous=batch;
    }
    return handler(notice?{_action:"cart_notice",body:packet.body,headers:packet.headers}:event);
  };
}
