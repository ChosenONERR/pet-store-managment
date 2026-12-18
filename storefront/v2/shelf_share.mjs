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
  const close='<view class="exit" bindtap="close">关闭</view>';
  inject("mini/pages/catalog.wxml",close,`<view class="share-tools">
      <button wx:if="{{detail && !opening}}" open-type="share" class="share-item">分享商品</button>
      ${close}
    </view>`);
  files.set("mini/app.wxss",files.get("mini/app.wxss")+`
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
  const dir=join(root,"share-1.0.1-r2","phone");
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
