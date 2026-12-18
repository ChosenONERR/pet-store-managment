// Separate client-only build: the private uploader verifies its original templates byte-for-byte.
import assert from "node:assert/strict";
import {readFile, mkdir, writeFile} from "node:fs/promises";
import {join, dirname} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {customerPhone} from "./shelf_customer.mjs";
import {settings} from "./shelf_private.mjs";
import {verifyPhone} from "./shelf_review.mjs";

const root=fileURLToPath(new URL("../../outputs/xingban_shelf_candidate/",import.meta.url));
const asset=name=>readFile(new URL(name,import.meta.url));
const landing=`<view class="share-landing" wx:if="{{singlePage}}">
  <image class="share-cover" src="/share_friends.jpg" mode="aspectFit"/>
  <view class="heading">常平宠速星｜宠物用品，一站购齐</view>
  <view>正品可查，用心守护每一份陪伴。</view>
  <view class="share-address">{{shopAddress}}</view>
  <view class="share-next">进入小程序，查看商品价格和货架位置</view>
</view>`;

export async function withSharing(original) {
  const files=new Map(original);
  const inject=(key,from,to)=>{
    const before=files.get(key);
    assert.equal(before.split(from).length,2,key);
    files.set(key,before.replace(from,()=>to));
  };
  for(const name of ["share_friends.jpg","share_timeline_400.jpg"])
    files.set("mini/"+name,await asset("shelf_"+name));
  files.set("mini/share.js",(await asset("shelf_share.js")).toString());
  inject("mini/app.js","  onLaunch(options) {",`  onShow(options) {
    if (!this.singlePage) require("./share").enter(this, options);
  },
  onLaunch(options) {
    this.singlePage = options?.scene === 1154;
    if (this.singlePage) { this.sheetOpen = true; return; }`);
  const header='<template is="brandHeader" data="{{nav:nav}}"/>';
  const config=JSON.parse(files.get("mini/app.json"));
  // Only the Moments viewer draws a native bar over our custom-navigation pages.
  config.singlePage={navigationBarFit:"squeezed"};
  files.set("mini/app.json",JSON.stringify(config,null,2)+"\n");
  for(const page of config.pages) {
    const key="mini/"+page;
    inject(key+".js","Page({",`require("../share").register("${page.slice(6)}", {`);
    inject(key+".wxml",header,landing+'\n<block wx:else>\n'+header);
    files.set(key+".wxml",files.get(key+".wxml")+'\n</block>\n');
  }
  files.set("mini/banners/gift.jpg",await asset("shelf_share_gift.jpg"));
  files.set("mini/treats.jpg",await asset("shelf_share_treats.jpg"));
  inject("mini/app.js","|| page.data.contactOpen","|| page.data.contactOpen || page.data.giftOpen");
  const cat="猫条 ×2", dog="狗条 ×2";
  const productSlide='<swiper-item wx:for="{{banners}}"';
  inject("mini/pages/home.wxml",productSlide,`<swiper-item wx:if="{{hasContact}}" bindtap="showVisitGift" aria-role="button" aria-label="本期到店礼，${cat}，${dog}，猫狗都养两份都送，查看领取方式">
      <image src="/banners/gift.jpg" mode="aspectFill"/>
      <view class="gift-copy">
        <view>加店主微信 · 每次到店可领</view>
        <view class="gift-title">本期到店礼</view>
        <view class="gift-list">${cat}　${dog}</view>
        <text class="gift-link">不消费也能领  ›</text>
      </view>
    </swiper-item>
    ${productSlide}`);
  files.set("mini/pages/home.wxml",files.get("mini/pages/home.wxml")+`
<view wx:if="{{giftOpen && !singlePage}}" class="gift-mask" bindtap="closeVisitGift" catchtouchmove="stopGiftTap">
  <scroll-view scroll-y class="gift-panel" catchtap="stopGiftTap">
    <view class="gift-inner">
      <view class="gift-title">本期到店礼</view>
      <image src="/treats.jpg" mode="widthFix" style="width:100%;display:block" aria-label="赠品示意图"/>
      <view class="gift-pair"><text>养猫送${cat}</text><text>养狗送${dog}</text></view>
      <view class="gift-both">猫狗都养？两份都送！</view>
      <view class="gift-steps">① 加店主微信，已加过不用再加<view>② 在微信里发张自家宠物的照片</view>③ 每次到店免费领，不消费也能领</view>
      <button class="gift-cta" bindtap="copyGiftWechat">复制店主微信号</button>
      <view class="gift-close" aria-role="button" bindtap="closeVisitGift">继续逛逛</view>
    </view>
  </scroll-view>
</view>`);
  const close='<view class="exit" bindtap="close">关闭</view>';
  inject("mini/pages/catalog.wxml",close,`<view class="share-tools">
      <button wx:if="{{detail && !opening}}" open-type="share" class="share-item">分享商品</button>
      ${close}
    </view>`);
  files.set("mini/app.wxss",files.get("mini/app.wxss")+`
.gift-copy { position:absolute; left:5%; top:32rpx; font-size:23rpx; line-height:1.3; font-weight:600; color:#492711 }
.gift-title { margin:10rpx 0; font-size:52rpx; font-weight:800; line-height:1.15 }
.gift-list { font-size:32rpx; margin-bottom:15rpx }
.gift-mask { position:fixed; inset:0; z-index:9999; background:rgba(28,17,7,.54); display:flex; justify-content:center; align-items:center }
.gift-mask .gift-panel { width:640rpx; max-height:78vh; border-radius:36rpx; background:white; text-align:center }
.gift-inner { padding:30rpx 36rpx 6rpx }
.gift-pair { display:flex; justify-content:space-around; font-size:30rpx; font-weight:600 }
.gift-both { margin:18rpx 0; color:#ad3516; font-weight:600 }
.gift-steps { background:#fff7e3; text-align:left; padding:20rpx 24rpx; font-size:27rpx; line-height:1.9; border-radius:20rpx }
.gift-inner .gift-cta { background:#ffcd28; color:#302112; width:100%; border-radius:50rpx; margin-top:26rpx; font-size:32rpx }
.gift-close { padding:22rpx; color:#77553a }
.gift-link { display:inline-block; font-size:23rpx; line-height:46rpx; border-radius:24rpx; padding:0 24rpx; background:#a93218; color:white }
.share-tools { display:flex; flex:none; align-items:center; margin-bottom:12rpx }
.share-tools .share-item,.sheet .share-tools .exit { color:#302112; padding:0 24rpx; width:auto; font-size:26rpx; line-height:64rpx; border-radius:32rpx; margin:0; font-weight:600 }
.share-tools .share-item { background:#ffcd28 }
.share-tools .share-item::after { border:0 }
.sheet .share-tools .exit { margin-left:auto }
.share-landing { display:flex; flex-direction:column; min-height:85vh; text-align:center; line-height:1.65; color:#423121 }
.share-cover { display:block; width:100%; height:80vw; flex:none }
.share-landing .heading { font-size:36rpx; margin:48rpx 0 12rpx }
.share-address { margin:36rpx 56rpx 48rpx; color:#795939 }
.share-next { margin-top:auto; padding:26rpx; background:#ffcd28; font-weight:600 }
`);
  for (const [path,data] of files) if(path.endsWith(".js"))new Function(data);
  assert([...files.values()].reduce((n,b)=>n+Buffer.byteLength(b),0)<2*1024*1024);
  return files;
}

async function build() {
  const dir=join(root,"share-1.0.1-r5","phone");
  const active=JSON.parse(await readFile(join(root,"active.json"),"utf8"));
  assert(active.access==="customers" && /^\d{13}-[a-f0-9-]{36}$/.test(active.phone));
  const original=await customerPhone(await settings(),"customers");
  for(const name of ["owner.js","owner.png"])
    original.set("mini/"+name,await readFile(join("D:/pet_store/website/outputs/xingban_demo_contact_20261215",name)));
  await verifyPhone(join(root,active.phone,"phone"),original);
  const files=await withSharing(original);
  if(process.argv[2]==="--build") {
    await mkdir(dirname(dir),{recursive:true});
    await mkdir(dir);
    for(const [name,data] of files) {
      const dest=join(dir,name);
      await mkdir(dirname(dest),{recursive:true});
      await writeFile(dest,data,{flag:"wx"});
    }
  }
  const bytes=await verifyPhone(dir,files);
  console.log("V1.0.1 手机包逐文件核对通过",{bytes,files:files.size});
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  assert(["--build","--check"].includes(process.argv[2]) && process.argv.length===3);
  build().catch(err=>{console.error("分享构建未通过",err.code||err.name);process.exitCode=1;});
}
