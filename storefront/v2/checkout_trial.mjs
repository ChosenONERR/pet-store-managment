import assert from "node:assert/strict";
import {build} from "./shelf_build.mjs";
import {withSharing} from "./shelf_share.mjs";
import {withWorkbench} from "./checkout_phone.mjs";
import {ownerHandler} from "./checkout_owner.mjs";

// No deployment or account discovery. A trial is confined to a single owner and mailbox.
export function trialHandler({appid,env,owner,start},cloud,inbox,now=Date.now) {
  assert(appid && env && Number.isSafeInteger(start));
  const read=ownerHandler({appid,env,access:"members",members:[owner]},cloud,owner);
  const active=()=>now()>=start && now()<start+7200000;
  const denied=()=>({denied:true});
  return async (event,context)=>{
    if (!active() || !read({action:"access"},context).owner) return denied();
    if (event?.action==="access") return {owner:true};
    if (event?.action==="overview") {
      const data=read(event,context);
      return data.demo ? {...data,pairing:true} : denied();
    }
    if (!["pending","decide"].includes(event?.action)) return denied();
    const item=await inbox.pending();
    if (!active()) return denied();
    if (!item || !Number.isSafeInteger(item.until) || item.until<=now() || item.until>now()+90000 ||
        !/^[a-f0-9]{48}$/.test(item.requestId) || !/^[1-9][0-9]{5}$/.test(item.code))
      return {pending:null};
    if (event.action==="pending") return {pending:{requestId:item.requestId,code:item.code,ms:item.until-now()}};
    if (event.requestId!==item.requestId || !["approve","reject"].includes(event.choice)) return denied();
    // The mailbox must atomically match and consume the still-live request.
    return {accepted:await inbox.decide(item.requestId,event.choice)};
  };
}

export async function trialPhone({appid,env}) {
  assert(/^wx[a-f0-9]{16}$/.test(appid) && /^[a-z0-9-]{3,64}$/.test(env));
  const files=await withSharing(await build());
  const project=JSON.parse(files.get("project.config.json"));
  assert.equal(project.appid,"touristappid");
  project.appid=appid;
  project.projectname="宠速星 P1 登录验收（模拟订单）";
  files.set("project.config.json",JSON.stringify(project));
  const source=files.get("mini/source.js");
  assert(source.includes("shelf:demo"));
  files.set("mini/source.js",source.replace("shelf:demo","p1:trial"));
  return withWorkbench(files,`const env=${JSON.stringify(env)};
let initialized=false;
module.exports=async (action,params={})=>{
  if (!initialized) {
    wx.cloud.init({env,traceUser:false});
    initialized=true;
  }
  const data=action==="decide" ? {action,requestId:params.requestId,choice:params.choice} : {action};
  const reply=await wx.cloud.callFunction({name:"checkoutTrial",config:{env},data});
  return reply.result;
};`);
}
