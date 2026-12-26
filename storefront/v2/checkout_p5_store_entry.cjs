// Mini program entry only. Never accept a private service target from a caller.
const denied={denied:true};
exports.bind=async function({cloud,policy,pair,shelf,forward}){
  const {storeShelfEntry}=await import("./checkout_p5_store_access.mjs");
  const {requestField}=await import("./checkout_p5_cart_access.mjs");
  const handle=storeShelfEntry({cloud,policy,pair,forward},shelf);
  return async(event,context)=>{
    if(!event||!Object.hasOwn(event,"action")||typeof event.action!=="string"||
       event.envName!==undefined&&event.envName!==policy.env)return denied;
    const {action}=event;
    const keys=action==="assist"?["op","fields"]:action==="lookup"?["scene"]:[requestField(action)];
    if(!keys[0]||keys.some(k=>!Object.hasOwn(event,k))||
       ["owner","openid","_action","payer","grant","amount","price","mchid","shopOwner","status","refundAmount","due","payment","transaction_id","cartRequest"]
         .some(k=>Object.hasOwn(event,k)))return denied;
    return handle({action,...Object.fromEntries(keys.map(k=>[k,event[k]]))},context);
  };
};
let service;
exports.main=async(event,context)=>{
  try{
    const cloud=require("wx-server-sdk");
    if(!service){
      cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
      const cfg=require("./policy.json");
      const {policy,pair,shelf}=cfg;
      const forward=async request=>{
        // Separate envelope: an older batch cannot accept this order.
        const reply=await require("@cloudbase/js-sdk").init({env:policy.env,endPointMode:"GATEWAY"}).callFunction({
          name:"petstar-pay-2zyv7xbn-demo-scfweb",method:"POST",
          header:{"X-Tcb-Webfn":"true","Content-Type":"application/json"},
          data:{_action:"store_customer",request}
        },undefined,{timeout:15000,retryOptions:{retries:0}});
        return {...reply,requestId:reply.requestID??reply.requestId};
      };
      if(policy.edition==="retail01"){
        service=import("./checkout_p5_retail_entry.mjs").then(m=>m.bindStore(cloud,cfg,exports.bind,forward));
      }else service=exports.bind({cloud,policy,pair,shelf,forward});
    }
    return await (await service)(event,context);
  }catch{return {unavailable:true};}
};
