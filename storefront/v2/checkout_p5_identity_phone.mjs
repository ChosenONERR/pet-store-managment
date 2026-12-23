import assert from "node:assert/strict";
import {mkdir,writeFile,readFile,readdir} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import {dirname} from "node:path";

export function page(config){
  return {
    data:{until:config.until,busy:false,title:"正在核对微信身份",tip:"请稍候",button:"重新检查",op:"status"},
    onLoad(){this.check();},
    onUnload(){this.closed=true;},
    async check(){
      if(this.data.busy||this.closed)return;
      this.setData({busy:true});
      const show=(title,tip,button,op)=>this.setData({title,tip,button:button||"",op:op||"status"});
      const request=async op=>(await wx.cloud.callFunction({name:config.order,
        data:{batch:config.batch,op}})).result;
      try{
        let op=this.data.op,response,attempt=0;
        // The final check outlasts the server's 15 s in-flight guard.
        const waits=[1500,3000,5000,6500];
        while(!this.closed){
          if(Date.now()>=config.end)return show("验收已到期","已停止本次模拟付款。");
          try{
            response=await request(op);
          }catch(e){
            if(this.closed)return;
            if(e?.errCode!==-1||attempt===waits.length)throw e;
            response={retry:true};
          }
          if(this.closed)return;
          if(op==="pay"&&response.state==="confirming"){
            show("正在核对模拟到账","正在按原订单查询，请稍候。");
            op="status";
            continue;
          }
          if(response.retry!==true||attempt===waits.length)break;
          op="status";
          show("正在重新查询","只查询原单，不会重复付款。");
          await new Promise(resolve=>setTimeout(resolve,waits[attempt++]));
        }
        if(this.closed)return;
        if(response.denied)return show("未通过身份核对","请用本次登记的店主微信扫码。","重新检查");
        if(response.state==="expired")return show("验收或订单已到期","已停止本次模拟付款。");
        if(response.state==="ready"||response.state==="reserved")
          return show("微信身份已核对","本次模拟回执丢失。点一次后请等待自动查单，不会实际扣款。",
            response.state==="ready"?"模拟付款 ¥88.00":"继续原单模拟付款","pay");
        if(response.state==="confirmed"&&response.simulation===true&&response.amount===8800&&
          Number.isSafeInteger(response.at)){
          const time=new Date(response.at+28800000).toISOString().slice(11,19);
          return show("模拟到账已确认","云端已保存 · "+time+"（北京） · 未实际扣款","重新读取到账记录");
        }
        show("等待云端确认","请稍等 15 秒后重新查单，不会重复付款。","重新查单");
      }catch(e){
        show("暂时无法确认","请稍后查询原单。"+(Number.isSafeInteger(e.errCode)?"错误码 "+e.errCode:""),"重新查单");
      }finally{if(!this.closed)this.setData({busy:false});}
    }
  };
}

export async function preview({dir,appid,env,batch,start,order,until}){
  const phone=dir+"/phone";
  assert(/^[A-Za-z0-9_:.\\/-]+$/.test(phone));
  const files={
    "project.config.json":JSON.stringify({appid,compileType:"miniprogram",libVersion:"3.15.2",
      miniprogramRoot:"mini/",projectname:"P5OwnerReceipt04",setting:{es6:true}}),
    "mini/app.js":'App({onLaunch(){wx.cloud.init({env:'+JSON.stringify(env)+',traceUser:false});}});',
    "mini/app.json":JSON.stringify({pages:["pages/check"],window:{navigationBarTitleText:"宠速星 · 模拟付款 04",
      navigationBarBackgroundColor:"#ffcd28",navigationBarTextStyle:"black"}}),
    "mini/pages/check.js":"Page(("+page.toString()+")("+JSON.stringify({batch,order,until,end:start+7200000})+"));",
    "mini/pages/check.wxml":'<view class="card"><view class="tag">店主验收　·　模拟付款</view>'+
      '<view class="title">{{title}}</view><view class="tip">{{tip}}</view>'+
      '<view class="bill">鲜鸡肉全价猫粮 · 1.5kg × 2<view>商品小计<text>¥98.00</text></view>'+
      '<view>满 80 减 10 元<text>−¥10.00</text></view><view class="total">模拟合计<text>¥88.00</text></view></view>'+
      '<button wx:if="{{button}}" disabled="{{busy}}" loading="{{busy}}" bindtap="check">{{button}}</button>'+
      '<view class="foot">截止：{{until}}（北京时间）</view></view>',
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
  // The owner opens WeChat's native preview. Never capture the preview code.
  assert(Date.now()<start+7200000);
  const response=execFileSync("cmd.exe",["/d","/c","D:\\Tencent\\微信web开发者工具\\cli.bat open --project "+
    phone],{windowsHide:true,stdio:"pipe",timeout:100000,encoding:"utf8"});
  assert(!/Error:|失败|invalid path/i.test(response));
  console.log("WeChat IDE open command completed");
}
