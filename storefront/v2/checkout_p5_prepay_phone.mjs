import assert from "node:assert/strict";
import {mkdir,writeFile,readFile,readdir} from "node:fs/promises";
import {dirname} from "node:path";

export function page(config,platform,makeCashier){
  const pay=makeCashier({platform,orderId:config.orderId});
  return {
    data:{until:config.until,title:"核对店主微信",tip:"扫码只查看订单，不会扣款。"},
    onLoad(){return this.refresh()},
    async refresh(op="status"){
      if(this.data.busy||op==="start"&&this.data.state!=="ready")return;
      this.setData({busy:true});
      let state;
      try{
        if(op==="start")state=(await pay()).state;
        else{
          const {result}=await platform.cloud.callFunction({name:"checkoutP5WechatOrder",data:{op,orderId:config.orderId}});
          state=result.denied?"denied":result.state;
        }
      }catch{}
      const [title,tip,button]=({
        locked:["店主身份已确认","验收订单已锁定，尚未开放付款。","刷新订单"],
        ready:["待付款","这是微信真实支付，请核对金额后操作。","微信支付 ¥0.01"],
        paid:["到账已确认","云端已核对本单，请勿重复支付。","重新读取记录"],
        checking:["正在核对原单","请稍后查单，不要重复支付。","查询原单"],
        expired:["付款窗口已结束","不能再发起付款。"],
        review:["需要核对","请保留记录，不要重复支付。"],
        denied:["未通过核对","请用登记的店主微信打开本次预览。","重新检查"]
      })[state]||["暂时无法确认","请重新读取订单。","重新读取记录"];
      this.setData({state:state||"",title,tip,button:button||"",busy:false});
    },
    check(){return this.refresh(this.data.state==="checking"?"check":"status")},
    submit(){return this.refresh("start")}
  };
}
export async function preview({dir,appid,env,orderId,until}){
  const phone=dir+"/phone";
  assert(/^[A-Za-z0-9_:.\\/-]+$/.test(phone));
  const files={
    "project.config.json":JSON.stringify({appid,compileType:"miniprogram",libVersion:"3.15.2",
      miniprogramRoot:"mini/",projectname:"P5WechatOwner01",setting:{es6:true}}),
    "mini/app.js":'App({onLaunch(){wx.cloud.init({env:'+JSON.stringify(env)+',traceUser:false});}});',
    "mini/app.json":JSON.stringify({pages:["pages/check"],window:{navigationBarTitleText:"宠速星 · 店主验收",
      navigationBarBackgroundColor:"#ffcd28",navigationBarTextStyle:"black"}}),
    "mini/cashier.js":await readFile(new URL("checkout_p5_cashier.cjs",import.meta.url),"utf8"),
    "mini/pages/check.js":"Page(("+page.toString()+")("+JSON.stringify({orderId,until})+",wx,require('../cashier.js').wechatCashier));",
    "mini/pages/check.wxml":'<view class="card"><view class="tag">店主验收　·　微信支付</view>'+
      '<view class="title">{{title}}</view><view class="tip">{{tip}}</view>'+
      '<view class="bill">门店自提验收 · 1 件<view class="total">订单金额<text>¥0.01</text></view></view>'+
      '<button wx:if="{{state===\'ready\'}}" disabled="{{busy}}" loading="{{busy}}" bindtap="submit">{{button}}</button>'+
      '<button wx:elif="{{button}}" disabled="{{busy}}" loading="{{busy}}" bindtap="check">{{button}}</button>'+
      '<view class="foot">订单到期：{{until}}（北京时间）</view></view>',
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
}
