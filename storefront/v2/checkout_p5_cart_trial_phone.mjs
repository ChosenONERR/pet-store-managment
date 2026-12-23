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
export function page(wx,end){
  return {
    data:{title:"正在核价",button:"重新检查",busy:false},
    onLoad(){this.check()},
    async check(){
      if(this.data.busy)return;
      if(Date.now()>=end)return this.setData({title:"验收已结束",button:""});
      this.setData({busy:true});
      const call=async data=>{
        const {result:r}=await wx.cloud.callFunction({name:"checkoutP5CartOrder",data});
        if(!r||!r.trial||r.paymentEnabled!==false)throw Error(r&&r.denied?"请用登记的店主微信打开":"暂时无法确认，请重新检查");
        return r;
      };
      try{
        const submit=this.data.button==="创建测试订单";
        let r;
        if(submit)r=await call({action:"submit",key:this.key});
        else{
          r=await call({action:"preview",lines:[{id:"p-000000000000000000000000000000000000001",qty:2}]});
          this.key=r.key;
          if(r.pending)r=await call({action:"resolve",key:r.key});
        }
        if(r.order&&r.order.status==="pending"&&r.order.bill.due===9800)
          this.setData({title:submit?"测试订单已创建":"已查回测试订单",ref:r.order.id.slice(-8),button:"重新查单"});
        else if(!submit&&r.bill&&r.bill.due===9800&&r.key)
          this.setData({title:"购物车核价完成",button:"创建测试订单"});
        else throw Error("请重新核价");
      }catch(e){this.setData({title:e.message==="请用登记的店主微信打开"?e.message:"暂时无法确认，请重新检查",button:"重新检查"});}
      finally{this.setData({busy:false});}
    }
  };
}
async function run(){
 const dir=resolve("outputs/checkout_p5_cart_trial01");
 const {env,appid,member}=await settings();
 const p=JSON.parse(await readFile(dir+"/order_v4/policy.json","utf8"));
 const end=p.start+7170000;
 assert(p.owner===member&&p.appid===appid&&p.env===env&&Date.now()>=p.start&&Date.now()<end);
  const phone=dir+"/phone";
  assert(/^[A-Za-z0-9_:.\\/-]+$/.test(phone));
  const files={
    "project.config.json":JSON.stringify({appid,compileType:"miniprogram",libVersion:"3.15.2",
      miniprogramRoot:"mini/",projectname:"P5CartTrial01",setting:{es6:true}}),
    "mini/app.js":'App({onLaunch(){wx.cloud.init({env:'+JSON.stringify(env)+',traceUser:false});}});',
    "mini/app.json":JSON.stringify({pages:["pages/check"],window:{navigationBarTitleText:"宠速星 · 店主验收",
      navigationBarBackgroundColor:"#ffcd28",navigationBarTextStyle:"black"}}),
    "mini/pages/check.js":"Page(("+page.toString()+")(wx,"+end+"));",
    "mini/pages/check.wxml":'<view class="card"><view class="tag">店主验收 · 购物车 01</view><view class="title">{{title}}</view><view class="tip">仅测试，不扣款，不影响库存</view><view class="bill">验收猫粮 · 1.5kg × 2<view class="total">测试合计<text>¥98.00</text></view></view><view wx:if="{{ref}}">订单尾号：{{ref}}</view><button wx:if="{{button}}" disabled="{{busy}}" loading="{{busy}}" bindtap="check">{{button}}</button><view class="foot">北京时间 11:17:45 停止受理</view></view>',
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
if(process.argv[2]==="preview")run().catch(e=>{console.error(e.code||"failed");process.exitCode=1});
