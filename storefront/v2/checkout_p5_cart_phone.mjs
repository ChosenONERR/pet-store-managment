// Explicit candidate build only. No merchant name, live endpoint or deploy step.
import assert from "node:assert/strict";
import {installPrivacy} from "./checkout_p5_privacy.mjs";
import {readFile} from "node:fs/promises";

const source=name=>readFile(new URL(name,import.meta.url),"utf8");
export async function installCartCheckout(files,{env}={}){
  assert(typeof env==="string"&&/^[-a-z0-9]{4,64}$/.test(env),"未提供独立购物车结算环境");
  const cart="mini/pages/cart.js",view="mini/pages/cart.wxml",pick="mini/pick_cart.js";
  const picker=files.get(pick);
  const end=picker.indexOf("  async checkout(){");
  assert(end>0&&picker.slice(end).includes('call("simulate"'));
  files.set("mini/cart_service.js",`const env=${JSON.stringify(env)};
let initialized=false;
module.exports=async(action,fields)=>{
  const campaign=["claimTicket","startTickets","pauseTickets"].includes(action);
  const switchOrder=action==="pauseCheckout"||action==="resumeCheckout";
  if(!switchOrder&&!campaign&&!["preview","submit","resolve","myOrders","shopOrders","myTickets","confirmPickup","refundOrder","refundReturned","recheckPayment"].includes(action))throw Error("未知结算操作");
  const data=switchOrder?{action,version:fields.version}:campaign?{action,campaignId:fields.campaignId}:action==="preview"?{action,lines:fields.lines.map(({id,qty})=>({id,qty}))}:
    action==="myOrders"||action==="shopOrders"||action==="myTickets"?{action,offset:fields.offset}:
    ["confirmPickup","refundOrder","refundReturned","recheckPayment"].includes(action)?{action,orderId:fields.orderId}:{action,key:fields.key};
  if(!initialized){wx.cloud.init({env,traceUser:false});initialized=true;}
  const {result}=await wx.cloud.callFunction({name:"checkoutP5CartOrder",config:{env},data});
  if(!result||result.denied||result.unavailable)throw Error("无法核对订单");
  return result;
};`);
  // Keep the existing six-digit picker, without its P4 simulation action.
  files.set(pick,picker.slice(0,end)+"};\n");
  files.set("mini/checkout_p5_cashier.js",await source("checkout_p5_cashier.cjs"));
  files.set("mini/checkout_p5_cart.js",await source("checkout_p5_cart.js"));
  function edit(name,from,to){
    const body=files.get(name);
    assert.equal(body.split(from).length,2,name+" 购物车模板已变化");
    files.set(name,body.replace(from,()=>to));
  }
  edit(cart,'  ...require("../pick_cart"),',`  ...require("../pick_cart"),
  ...require("../checkout_p5_cart")({platform:wx,call:require("../cart_service"),
    cashier:require("../checkout_p5_cashier").cashier}),`);
  edit(cart,"    this.resumeScan(); return this.reload();",
    "    this.restoreCheckout(); this.resumeScan(); return this.reload();");
  edit(view,'  <view class="scan-strip">',`  <view class="bill-row" aria-role="button" bindtap="orders">我的订单 ›</view>
  <view wx:if="{{paymentHint}}" class="bill-row">
    <text>{{paymentHint}}</text>
    <button size="mini" bindtap="restoreCheckout" disabled="{{paying}}" loading="{{paying}}">查原单</button>
  </view>
  <view class="scan-strip">`);
  edit(view,'|| paying || !count}}">去结算 · 模拟',
    '|| paying || paymentHint || !count}}">去结算 · ¥{{total}}');
  edit(view,"暂不支持在线支付和配送，请到店选购结算","仅限到店自提，不支持配送");
  // Keep the P4 picker separate from payment-backed order history.
  const pages="mini/pages/",orders=pages+"orders.",work=pages+"workbench.";
  const app=JSON.parse(files.get("mini/app.json"));
  app.pages.push("pages/picker");
  files.set("mini/app.json",JSON.stringify(app));
  for(const ext of ["js","json","wxss"])files.set(pages+"picker."+ext,files.get(orders+ext));
  const old=files.get(orders+"wxml"),template=old.indexOf('<view class="order-page">');
  const list=old.indexOf('<view class="lead" wx:if="{{orders.length && owner}}">');
  assert(template>0&&list>template&&old.slice(0,template).includes("</template>"));
  files.set(pages+"picker.wxml",old.slice(template,list)+"</view>");
  files.set(orders+"wxml",old.slice(0,template)+"\n"+await source("checkout_p5_center.wxml"));
  files.set(orders+"wxss",files.get(orders+"wxss")+"\n"+await source("checkout_p5_center.wxss"));
  files.set(orders+"js",await source("checkout_p5_center.js"));
  files.set(orders+"json",JSON.stringify({navigationStyle:"default",navigationBarTitleText:"我的订单",
    enableShareAppMessage:false,enableShareTimeline:false}));
  edit(work+"js",'/pages/orders?mode=pick','/pages/picker?mode=pick');
  edit(work+"js",'  pick(){','  manage(){wx.navigateTo({url:"/pages/orders?mode=shop"});},\n  pick(){');
  edit(work+"wxml","宠速星 · 模拟工作台，不收款","宠速星 · 店主工作台");
  function replaceSection(file,start,end,replacement){
    const body=files.get(file),i=body.indexOf(start),j=body.indexOf(end,i);
    assert(i>=0&&j>i,file+" 工作台模板已变化");
    edit(file,body.slice(i,j),replacement);
  }
  replaceSection(work+"js","result.orders=","if (result.pairing",'this.setData({ready:true});\n      ');
  replaceSection(work+"wxml",'<view class="summary">','<button bindtap=',
    '<button bindtap="manage">订单管理 ›</button>\n    ');
  replaceSection(work+"wxml",'<view class="title">到店订单</view>','<button bindtap="back">','</block>\n  ');
  return files;
}

// Candidate only: one host-configured campaign, separate from the old trial.
export async function integratedPhone({appid,env}){
  const {cloudPhone}=await import("./checkout_p4_cloud_phone.mjs");
  const files=await installCartCheckout(await cloudPhone({appid,env}),{env});
  installPrivacy(files);
  const guide="mini/pages/guide.wxml";
  files.set(guide,files.get(guide)
    .replace("小程序仅供选购，暂不支持在线支付和配送。","仅限到店自提，不提供配送。")
    .replace("请到店选购，联系店主结算。","请在购物车结算，付款后向店主出示订单。"));
  const key="mini/demo_wallet.js",old=files.get(key);
  const start=old.indexOf("let state="),end=old.indexOf("function badge(");
  assert(start>0&&end>start);
  files.set(key,old.slice(0,start)+`
let items=[],generation=0,offer=null;
function wallet(){return items;}
async function refresh(){
  const request=++generation;
  const result=await require("./cart_service")("myTickets",{offset:0});
  if(request!==generation)return;
  if(!Array.isArray(result.items))throw Error();
  offer=result.offer;
  items=result.items.map(c=>({...c,limit:1,per:1,show:true,
    tickets:[{user}],reserved:c.status==="available"?0:1}));
}
async function take(id){
  const result=await require("./cart_service")("claimTicket",{campaignId:id});
  await refresh();
  return result.message;
}
function list(){
  const now=Date.now();
  const rows=items.map(c=>{
    const state=c.status==="redeemed"?"已使用":c.reserved?"订单占用中":
      now>=c.useEnd?"已过期":now<c.useStart?"待生效":"可使用";
    return {id:c.id,title:label(c),count:1,available:false,visible:state==="可使用",
      activeCount:state==="可使用"?1:0,state,status:state,
      terms:c.stack?"可叠加":"不可叠加",time:timeText(c.useStart)+" 至 "+timeText(c.useEnd)};
  });
  if(offer)rows.unshift({id:offer.id,title:offer.title,count:0,activeCount:0,visible:true,available:true,
    terms:(offer.stack?"可叠加":"不可叠加")+" · 每人限领 1 张",time:timeText(offer.useStart)+" 至 "+timeText(offer.useEnd)});
  return rows;
}
`+old.slice(end).replace("take:refresh","take"));
  const desk=files.get("mini/desk.js");
  files.set("mini/desk.js",desk.replace('if(action==="banners")',`
    if(action==="access"||action==="overview"){
      const r=await require("./cart_service")("myTickets",{offset:0});
      return {owner:r.canManage,control:r.control||null,checkout:r.checkout||null};
    }
    if(action==="banners")`));
  const work="mini/pages/workbench";
  files.set(work+".js",files.get(work+".js")
    .replace("!result?.demo || !Array.isArray(result.orders)","!result?.owner")
    .replace("this.setData({ready:true});","this.setData({ready:true,control:result.control,checkout:result.checkout});")
    .replace("  manage(){",`  async toggleCheckout(){
    const {ready,checkout,busy}=this.data;
    if(!ready||busy||!checkout)return;
    this.setData({busy:true});
    try{
      const yes=await new Promise(done=>wx.showModal({title:checkout.paused?"恢复接单？":"暂停新单？",
        content:"已打开的微信收银台仍可能付款。查单、提货和退款不受影响。",
        success:r=>done(r.confirm),fail:()=>done(false)}));
      if(!yes||!this.visit)return;
      await require("../cart_service")(checkout.paused?"resumeCheckout":"pauseCheckout",{version:checkout.version});
    }catch{wx.showToast({title:"请刷新核对接单状态",icon:"none"});}
    finally{this.setData({busy:false});if(this.visit)await this.onShow();}
  },
  async toggleTickets(){
    const {ready,control,busy}=this.data;
    if(!ready||busy||!control||control.ended)return;
    this.setData({busy:true});
    try{
      const yes=await new Promise(done=>wx.showModal({title:control.paused?"开启发券？":"暂停发券？",
        content:control.title+" · 每人限领一张。暂停不影响已领券。",
        success:r=>done(r.confirm),fail:()=>done(false)}));
      if(!yes||!this.visit)return;
      await require("../cart_service")(control.paused?"startTickets":"pauseTickets",{campaignId:control.id});
    }catch{wx.showToast({title:"请刷新核对发券状态",icon:"none"});}
    finally{this.setData({busy:false});if(this.visit)await this.onShow();}
  },
  manage(){`));
  files.set(work+".wxml",files.get(work+".wxml").replace('<button bindtap="access">核对新微信</button>',
    `<button wx:if="{{checkout}}" disabled="{{busy}}" bindtap="toggleCheckout">{{checkout.paused?'已暂停 · 恢复接单':'暂停新单'}}</button>
    <view class="ticket" wx:if="{{control}}">
      <view class="line">{{control.title}} · {{control.ended?'已结束':control.paused?'已暂停':'发放中'}}</view>
      <view class="muted">已领 {{control.issued}} / {{control.limit}} 张 · 每人限领一张</view>
      <button wx:if="{{!control.ended}}" disabled="{{busy}}" bindtap="toggleTickets">{{control.paused?'开启发券':'暂停发券'}}</button>
    </view>`));
  const cart="mini/pages/cart.js";
  const js=files.get(cart);
  assert(js.includes("...require(\"../checkout_p5_cart\")"));
  files.set(cart,js.replace("...require(\"../checkout_p5_cart\")",
    'refreshTickets(){return require("../demo_wallet").refresh();},\n  ...require("../checkout_p5_cart")'));
  return files;
}
