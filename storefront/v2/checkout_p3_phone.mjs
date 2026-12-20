import assert from "node:assert/strict";
import {cameraDemo} from "./checkout_camera.mjs";
import {withBanners} from "./checkout_banners_phone.mjs";
import {withWorkbench} from "./checkout_phone.mjs";
import {withIdentity} from "./checkout_identity.mjs";

export function dynamicHome(files){
  const key="mini/pages/home.js";
  const js=files.get(key);
  assert(js.includes("const shown=slides.filter")&&js.includes("    this.updateSlides();"));
  files.set(key,js.replace("const shown=slides.filter","const shown=(this.liveSlides||slides).filter")
    .replace("...slides.map","...(this.liveSlides||slides).map")
    .replace("  onHide() {","  onHide() { this.bannerVisit=null;")
    .replace("  onUnload() {","  onUnload() { this.bannerVisit=null;")
    .replace("    this.updateSlides();",`    this.updateSlides();
    const visit=this.bannerVisit={};
    require("../desk")("banners").then(result=>{
      if(visit!==this.bannerVisit)return;
      const rows=result?.slides;
      if(!Array.isArray(rows)||rows.length!==4||new Set(rows.map(r=>r.key)).size!==4)throw Error();
      this.liveSlides=rows.map(row=>{
        const original=slides.find(s=>s.key===row.key);
        const target=slides.find(s=>s.key===row.target);
        if(!original||!target||typeof row.src!=="string"||
          !(row.src===original.src || row.src.startsWith("https://")))throw Error();
        return {...row,name:target.name,remote:row.src.startsWith("https://")?row.src:""};
      });
      this.updateSlides();
    }).catch(()=>{
      if(visit===this.bannerVisit){
        this.liveSlides=null;
        this.updateSlides();
        wx.showToast({title:"轮播暂不可用，已显示原版",icon:"none"});
      }
    });
`));
  const markup="mini/pages/home.wxml";
  // Keep packaged images visible beneath optional remote art, including on network failure.
  const overlay='<image wx:if="{{item.remote}}" src="{{item.remote}}" mode="aspectFill" style="position:absolute;left:0;top:0;width:100%;height:100%"/>';
  for(const name of ["gift","care"]){
    const original='src="/banners/'+name+'.jpg" mode="aspectFill"/>';
    assert(files.get(markup).includes(original));
    files.set(markup,files.get(markup).replace(original,original+"\n      "+overlay));
  }
  return files;
}

export async function phone({appid,env},coupons=false){
  const files=dynamicHome(withBanners(await cameraDemo()));
  const project=JSON.parse(files.get("project.config.json"));
  files.set("project.config.json",JSON.stringify({...project,appid,projectname:"宠速星 P3 轮播验收"}));
  files.set("mini/source.js",files.get("mini/source.js").replace("p2:scan-demo","p3:banner-demo"));
  const result=await withIdentity(await withWorkbench(files,`const env=${JSON.stringify(env)};
let initialized=false;
module.exports=async (action,params={})=>{
  if(!initialized){wx.cloud.init({env,traceUser:false});initialized=true;}
  const data=action==="decide"?{action,requestId:params.requestId,choice:params.choice}:{action};
  if(action==="take"){data.id=params.id;data.version=params.version;}
  const response=await wx.cloud.callFunction({name:"${coupons?"checkoutP3CouponTrial":"checkoutP3Trial"}",config:{env},data});
  return response.result;
};`));
  if(!coupons)return result;
  const {withCoupons}=await import("./checkout_coupon_phone.mjs");
  return cloudCoupons(await withCoupons(result,[]));
}
export function cloudCoupons(pack){
  const wallet=pack.get("mini/demo_wallet.js");
  pack.set("mini/demo_wallet.js",wallet.slice(0,wallet.indexOf("const campaigns="))+`
const user="A";
let state={items:[],version:0};
function wallet(){return state.items;}
async function refresh(id){
  const r=await require("./desk")(id?"take":"wallet",{id,version:state.version});
  if(r.error)return r.error;
  if(!Array.isArray(r.items))throw Error();
  if(r.version>=state.version)state=r;
  return "已模拟领取";
}
`+wallet.slice(wallet.indexOf("function list()"),wallet.indexOf("function take("))+wallet.slice(wallet.indexOf("function badge(")).replace("list,take,estimate","list,take:refresh,refresh,estimate"));
  const edit=(page,fn)=>pack.set("mini/pages/"+page,fn(pack.get("mini/pages/"+page)));
  edit("home.js",s=>s.replace('try { this.setData({coupons:require("../demo_wallet").summary()}); }', 'try { const w=require("../demo_wallet"); w.refresh().then(()=>this.setData({coupons:w.summary()})).catch(()=>this.setData({coupons:null})); }'));
  edit("coupons.wxml",s=>s.replace("本机模拟","验收模拟"));
  edit("cart.js",s=>s.replace("    this.resumeScan();",`
    this.setData({walletPending:true,walletFailed:false});
    require("../demo_wallet").refresh().then(()=>{
      if(this.visit!==visit)return;
      this.setData({walletPending:false});
      this.render(this.data.checking);
    }).catch(()=>{
      if(this.visit===visit)this.setData({walletPending:false,walletFailed:true});
    });
    this.resumeScan();`).replace("  async copy() {",`  async copy() {
    if(this.data.walletPending||this.data.walletFailed)return;
    const visit=this.visit;`).replace("      if (!await this.reload()) return;",`
      try { await require("../demo_wallet").refresh(); }
      catch {
        if(this.visit===visit)this.setData({walletFailed:true});
        return;
      }
      if(this.visit!==visit||!await this.reload()||this.visit!==visit)return;`));
  edit("cart.wxml",s=>s.replace('    <view class="bill">',`    <view wx:if="{{walletFailed}}" class="connection" bindtap="onShow">优惠券核对失败 · 点此重试 ↻</view>
    <view wx:elif="{{walletPending}}" class="sub">正在核对优惠券…</view>
    <view wx:else class="bill">`).replace('disabled="{{copying ||','disabled="{{walletPending || walletFailed || copying ||'));
  return pack;
}
