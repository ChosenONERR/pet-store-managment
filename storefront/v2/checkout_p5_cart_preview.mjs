import assert from "node:assert/strict";
import {mkdir,writeFile,readFile,readdir} from "node:fs/promises";
import {dirname} from "node:path";

import {settings} from "./shelf_private.mjs";
import {resolve,join} from "node:path";
import {tmpdir} from "node:os";
import {randomBytes} from "node:crypto";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
const exec=promisify(execFile);
function page(wx,end){
  const id="p-"+"1".padStart(39,"0"),key="cart-live02";
  const app={key,source:key,lines:wx.getStorageSync(key)||{[id]:2},busy:new Set(),unchecked:new Set(),snapshots:{},saveDisplay(){},badge(){}};
  const call=async(action,fields)=>{
    const {result:r}=await wx.cloud.callFunction({name:"checkoutP5CartOrder",data:{action,...fields}});
    if(!r||r.denied||r.unavailable||r.expired)throw Error();
    if(r.order&&r.order.bill.due!==1)throw Error();
    return r;
  };
  return {
    ...require("../checkout")({platform:wx,call,application:()=>app,cashier:require("../cashier").cashier}),
    data:{count:2,total:"0.01",couponLines:[{label:"满98减97.99元",amount:"¥97.99"}],
      lines:[{id,qty:2,checkedItem:true,name:"验收猫粮",spec:"1.5kg",saleUnit:"件",price:"49.00",originalPrice:60}]},
    onLoad(){this.visit={};this.reload();this.restoreCheckout();},
    reload(){this.setData({done:!app.lines[id],expired:Date.now()>=end});}
  };
}
export async function preview(){
 const dir=resolve("outputs/checkout_p5_cart_live02");
 const {env,appid,member}=await settings();
 const p=JSON.parse(await readFile(dir+"/state.json","utf8"));
 const end=p.start+6240000;
 assert(p.owner===member&&Date.now()<end);
  const phone=dir+"/phone";
  assert(/^[A-Za-z0-9_:.\\/-]+$/.test(phone));
  const files={
    "project.config.json":JSON.stringify({appid,compileType:"miniprogram",libVersion:"3.15.2",
      miniprogramRoot:"mini/",projectname:"P5CartLive02",setting:{es6:true}}),
    "mini/app.js":'App({onLaunch(){wx.cloud.init({env:'+JSON.stringify(env)+',traceUser:false});}});',
    "mini/app.json":JSON.stringify({pages:["pages/check"],window:{navigationBarTitleText:"宠速星 · 店主验收",
      navigationBarBackgroundColor:"#ffcd28",navigationBarTextStyle:"black"}}),
    "mini/pages/check.js":"Page(("+page.toString()+")(wx,"+end+"));",
    "mini/checkout.js":await readFile(new URL("checkout_p5_cart.js",import.meta.url),"utf8"),
    "mini/cashier.js":await readFile(new URL("checkout_p5_cashier.cjs",import.meta.url),"utf8"),
    "mini/pages/check.wxml":'<view class="card"><view class="tag">店主验收 · 购物车 02</view><view wx:if="{{done}}" class="title">已支付 ¥0.01 · 已核销验收券，购物车已清空</view><block wx:else><view class="title">门店自提 · 真实付款</view><view class="bill">验收猫粮 · 1.5kg × 2<view>商品小计<text>¥98.00</text></view><view>验收券<text>−¥97.99</text></view><view class="total">实付<text>¥0.01</text></view></view><view>{{paymentHint}}</view><button wx:if="{{paymentHint}}" bindtap="restoreCheckout" disabled="{{paying}}">查原单</button><button wx:else bindtap="checkout" disabled="{{paying || expired}}" loading="{{paying}}">微信支付 ¥0.01</button></block></view>',
    "mini/pages/check.wxss":'page{background:#fffaef;color:#342517;font-size:30rpx;line-height:1.6}'+
      '.card{margin:54rpx 28rpx;padding:40rpx 32rpx;background:#fff;border-radius:32rpx}'+
      '.tag{font-weight:bold;color:#945014}.title{font-weight:bold;font-size:42rpx;margin:16rpx 0}'+
      '.tip,.foot{color:#736356;font-size:26rpx}.bill{background:#fff6db;border-radius:20rpx;margin:36rpx 0;padding:26rpx}'+
      '.bill view{display:flex;justify-content:space-between;margin-top:14rpx}.total{font-weight:bold;font-size:34rpx;color:#ab3e20;border-top:1rpx solid #ecdba7;padding-top:18rpx}'+
      'button{background:#ffcd28;color:#342517;border-radius:60rpx}button:after{border:0}.foot{margin-top:26rpx}'
  };
  const existing=(await readdir(dir)).includes("phone");
  if(existing)assert.deepEqual((await readdir(phone,{recursive:true})).map(s=>s.replaceAll("\\","/")).sort(),
    [...Object.keys(files),"mini","mini/pages"].sort());
  else await mkdir(phone);
  for(const [key,value] of Object.entries(files)){
    if(existing){
      assert.equal(await readFile(phone+"/"+key,"utf8"),value);
      continue;
    }
    await mkdir(dirname(phone+"/"+key),{recursive:true});
    await writeFile(phone+"/"+key,value,{flag:"wx"});
  }
    const file=join(tmpdir(),"p5-cart-"+randomBytes(6).toString("hex")+".png");
    assert(/^[A-Za-z0-9_:.\\/-]+$/.test(file));
    await exec("cmd.exe",["/d","/c","D:\\Tencent\\微信web开发者工具\\cli.bat preview --project "+dir+"/phone --qr-format image --qr-output "+file],
      {windowsHide:true,timeout:150000});
    // WeChat DevTools may return a JPEG even for a .png output path.
    const image=await readFile(file);
    assert(image.length>500);
    if(image.readUInt32BE(0)===0x89504e47)return console.log(file);
    assert(image.readUInt16BE(0)===0xffd8&&image.readUInt16BE(image.length-2)===0xffd9);
    const jpg=file.slice(0,-4)+".jpg";
    await writeFile(jpg,image,{flag:"wx",mode:0o600});
    return console.log(jpg);
  }
