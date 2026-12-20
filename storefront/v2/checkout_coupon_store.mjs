import {fileURLToPath} from "node:url";
import {versionStore} from "./checkout_banner_store.mjs";
import {validateTerms,claim} from "./checkout_coupons.mjs";

export const couponFolder=fileURLToPath(new URL("../../outputs/checkout_p3_coupons/",import.meta.url));
const keys="type value min cap stack show limit per start end useStart useEnd".split(" ");
const actors=["A","B"];
function invalid(items){
  return !Array.isArray(items)||items.length>100||items.some((c,i)=>validateTerms(c)||
    c.id!==i+1||typeof c.paused!=="boolean"||!Array.isArray(c.tickets)||c.tickets.length>c.limit||
    c.tickets.some(t=>!actors.includes(t?.user)||!Number.isSafeInteger(t.at)));
}
export function couponStore(folder=couponFolder){
  return versionStore(folder,invalid,()=>[]);
}
export function operate(store,request,now){
  const state=store.read();
  if(request.action==="list")return [200,state];
  if(state.recovered!==undefined)return [409,{error:"配置异常，已回退只读，请核对保存记录"}];
  const conflict=[409,{error:"配置已变化，请重新载入"}];
  if(state.version!==request.version)return conflict;
  const {items}=state;
  if(request.action==="create"){
    if(items.length>=100)return [400,{error:"本次模拟最多 100 个活动"}];
    const terms=Object.fromEntries(keys.map(k=>[k,request.terms?.[k]]));
    const error=validateTerms(terms);
    if(error||terms.end<=now)return [400,{error:error||"领券结束时间已过"}];
    items.push({...terms,id:items.length+1,paused:false,tickets:[]});
  }else{
    const c=items.find(x=>x.id===request.id);
    if(!c)return [400,{error:"活动不存在"}];
    if(request.action==="pause")c.paused=!c.paused;
    else if(request.action==="display")c.show=!c.show;
    else if(request.action==="claim"&&actors.includes(request.user)){
      const error=claim(c,request.user,now);
      if(error)return [400,{error}];
    }else return [400,{error:"只允许模拟领券，不核销"}];
  }
  const version=store.save(state);
  return version===null?conflict:[200,{items,version}];
}
