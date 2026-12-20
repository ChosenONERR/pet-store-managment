import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {phone} from "./checkout_p3_phone.mjs";
import {installEntries} from "./checkout_p4_phone.mjs";
import {defaults} from "./checkout_banners.mjs";

const load=name=>readFile(new URL(name,import.meta.url),"utf8");
export async function cloudPhone(cfg){
  // Build from P3, never from the tourist P4 app with local identity switches.
  return wireCloud(await phone(cfg,true),cfg.env);
}
export async function wireCloud(files,env){
  const slides=defaults().map(({key,target})=>({key,target,from:0,until:null,src:"/banners/"+key+".jpg"}));
  files.set("mini/desk.js",`const env=${JSON.stringify(env)};
let initialized=false;
module.exports=async(action,params={})=>{
  if(action==="banners")return {slides:${JSON.stringify(slides)}};
  if(!initialized){wx.cloud.init({env,traceUser:false});initialized=true;}
  let result;
  try{
    const reply=await wx.cloud.callFunction({name:"checkoutP4PickTrial",config:{env},data:{...params,action}});
    result=reply.result;
  }catch{throw Error("网络异常，请刷新核对后重试");}
  if(result?.denied)throw Error("当前微信无权限或验收已结束");
  if(!result||result.unavailable)throw Error("暂时无法核对，请刷新重试");
  if(result.error)throw Error(result.error);
  return result;
};`);
  const app=JSON.parse(files.get("mini/app.json"));
  app.pages.push("pages/orders","pages/access");
  files.set("mini/app.json",JSON.stringify(app));
  for(const key of ["orders","access"]){
    files.set("mini/pages/"+key+".json",JSON.stringify({navigationStyle:"default",
      navigationBarTitleText:key==="orders"?"到店结算 · 模拟":"验收微信登记",
      enableShareAppMessage:false,enableShareTimeline:false}));
    files.set("mini/pages/"+key+".wxss",await load("checkout_p4_page.wxss"));
  }
  for(const ext of ["js","wxml"])files.set("mini/pages/access."+ext,await load("checkout_p4_access."+ext));
  await installEntries(files,true);
  function edit(key,from,to){
    const path="mini/"+key,s=files.get(path);
    assert.equal(s.split(from).length,2,key);
    files.set(path,s.replace(from,()=>to));
  }
  edit("source.js","p3:banner-demo","p4:cloud-demo");
  edit("demo_wallet.js","const best=quote(total,wallet(),user,Date.now());",
    "const best=quote(total,wallet().map(c=>({...c,tickets:c.tickets.slice(c.reserved||0)})),user,Date.now());");
  edit("demo_wallet.js","const activeCount=now<c.useEnd?count:0;","const activeCount=now<c.useEnd?Math.max(0,count-(c.reserved||0)):0;");
  edit("demo_wallet.js",'?"已过期":"可使用"','?"已过期":c.reserved?"已占用或模拟使用":"可使用"');
  edit("pages/cart.js","  async copy() {",'  access(){wx.navigateTo({url:"/pages/access"});},\n  async copy() {');
  edit("pages/workbench.wxml",'<button bindtap="pick">','<button bindtap="access">核对新微信</button><button bindtap="pick">');
  edit("pages/workbench.js","  pick(){",'  access(){wx.navigateTo({url:"/pages/access"});},\n  pick(){');
  edit("pages/orders.wxml","本机演练 · 不收款 · 重启后订单清空", "双微信验收 · 仅模拟付款 · 不扣款");
  for(const [key,body] of files)if(key.endsWith(".js")){
    new Function(body);
    assert(!/requestPayment|checkoutP3CouponTrial|\.rehearsal\(/.test(body),key);
  }
  assert([...files.values()].reduce((size,v)=>size+Buffer.byteLength(v),0)<2*1024*1024);
  return files;
}
