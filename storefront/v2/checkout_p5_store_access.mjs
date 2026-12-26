import {caller} from "./shelf_caller.cjs";
import {assist} from "./checkout_p5_store_pick.mjs";
import {cartBackend} from "./checkout_p5_cart_backend.mjs";
import {createHash} from "node:crypto";
import {orderEntry,privateEntry,timerEntry} from "./checkout_p5_cart_access.mjs";

const denied={denied:true};

// Server-side only. No fallback to general customer access in this candidate.
function admitted({policy,pair},actor){
  if(!pair||pair.appid!==policy.appid||pair.env!==policy.env||pair.owner!==policy.shopOwner||
    typeof pair.identityBatch!=="string"||!/^[a-f0-9]{32}$/.test(pair.identityBatch)||
    typeof pair.guest!=="string"||!/^[a-f0-9]{64}$/.test(pair.guest)||
    typeof actor!=="string"||!/^[a-f0-9]{64}$/.test(actor))return false;
  return (policy.edition==="retail01"&&policy.audience==="customers")||actor===policy.shopOwner||
    createHash("sha256").update(pair.identityBatch+actor).digest("hex")===pair.guest;
}

// Use the same immutable catalog for scan resolution and assisted shopping.
// Only the server receives the verified label map, never the phone.
export function storeShelfEntry(host,{raw,revision,labels}){
  if(revision!==host.policy.revision||createHash("sha256").update(raw).digest("hex")!==revision||
    !Array.isArray(labels)||!labels.length)throw Error("请核对货架及实物码版本");
  const ids=new Set(JSON.parse(raw).rows.map(p=>p.id));
  const lookup=new Map();
  for(const {scene,id} of labels){
    if(!/^t2_[A-Za-z0-9_-]{20}$/.test(scene)||lookup.has(scene)||!ids.has(id))throw Error("实物码绑定异常");
    lookup.set(scene,id);
  }
  return storeOrderEntry({...host,readCatalog:async()=>raw,resolveScene:scene=>lookup.get(scene)});
}
function scoped(host,actor){
  const {policy}=host;
  if(policy.access!=="customers"||policy.collection!=="checkout_p5_cart_store01"||
    !/^[a-f0-9]{64}$/.test(policy.shopOwner)||!/^[a-f0-9]{64}$/.test(actor)||
    !/^[a-f0-9]{64}$/.test(policy.revision))throw Error("营业配置未确认");
  return {...host,policy:{...policy,access:"members",members:[policy.shopOwner,actor]}};
}

// Limit membership to the current verified invocation; never mutate shared policy.
export function storeOrderEntry(host){
  return async(event,context)=>{
    try{
      const wx=host.cloud.getWXContext();
      if(wx?.ENV!==host.policy.env)return denied;
      const actor=caller(host.policy,{getWXContext:()=>wx},context);
      if(!admitted(host,actor))return denied;
      const local=scoped(host,actor);
      if(event?.action==="assist")return await assist(local,actor,event);
      if(event?.action==="lookup"){
        if(!/^t2_[A-Za-z0-9_-]{20}$/.test(event.scene)||typeof event.scene!=="string"||
          (event.envName!==undefined&&event.envName!==host.policy.env)||
          Object.keys(event).some(k=>!["action","scene","envName","userInfo"].includes(k)))return denied;
        const id=await host.resolveScene(event.scene,host.policy.revision);
        return /^p-\d{39}$/.test(id)&&typeof id==="string"?{id}:denied;
      }
      return orderEntry(local)(event,context);
    }catch{return {unavailable:true};}
  };
}

// Private service only. Actor is untrusted until privateEntry consumes the
// single-use grant bound to actor, input, environment and catalog revision.
export function storePrivate(host,createBackend){
  const fixed=scoped(host,host.policy.shopOwner);
  const backend=createBackend(fixed);
  return async event=>{
    const customer=event?._action==="cart_customer";
    if(customer&&!admitted(host,event.owner))return denied;
    return privateEntry(customer?scoped(host,event.owner):fixed,backend)(event);
  };
}

export function storeTimer(host){
  return timerEntry(scoped(host,host.policy.shopOwner));
}

export function storePayment(host,{raw,merchant,allowOrders,allowPickup,allowRefund,shipping}){
  const {revision,updatedAt,maxAge}=host.policy;
  const now=(host.now??Date.now)();
  if(typeof raw!=="string"||createHash("sha256").update(raw).digest("hex")!==revision||
    !Number.isSafeInteger(updatedAt)||updatedAt>now||!Number.isSafeInteger(maxAge)||maxAge<=0||
    maxAge>30*3600000)throw Error("货架版本不一致");
  return storePrivate(host,fixed=>cartBackend({...fixed,merchant,shipping,readCatalog:async()=>Buffer.from(raw),
    allowOrders:()=>allowOrders?.()===true&&(host.now??Date.now)()-updatedAt<maxAge,
    allowPickup:()=>allowPickup?.()===true,allowRefund:()=>allowRefund?.()===true}));
}
