import assert from "node:assert/strict";
import {mkdir,writeFile,readFile,readdir} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import {dirname} from "node:path";

export function page(config){
  return {
    data:{until:config.until,title:"核对店主微信",tip:"仅模拟，不会扣款"},
    onLoad(){this.refresh()},
    onUnload(){this.closed=true;clearTimeout(this.timer)},
    check(){this.refresh(this.data.button==="开始模拟付款和退款"?"start":"status")},
    async refresh(op="status"){
      if(this.closed||this.data.busy)return;
      clearTimeout(this.timer);
      this.setData({busy:true});
      let state;
      try{
        const {result}=await wx.cloud.callFunction({name:config.order,data:{op,batch:config.batch}});
        state=result.denied?"denied":result.state;
      }catch{}
      if(this.closed)return;
      const [title,tip,button]=({
        ready:["店主身份已确认","点击一次，后台将模拟付款和全额退款。","开始模拟付款和退款"],
        payment:["正在补查模拟付款","请等待后台核对，页面会自动刷新。"],
        refund:["模拟付款已确认","后台正在核对全额退款，请稍候。"],
        done:["模拟退款已确认","付款和退款均已核对 · 未实际扣款","重新读取记录"],
        review:["需要核对","请截图反馈，不要重复操作。"],
        expired:["验收已到期","本批已停止。"],
        late:["本批即将结束","已停止新演练。"],
        denied:["身份未通过","请使用登记的店主微信。"]
      })[state]||["暂时无法查询","请重新读取原单。","重新读取记录"];
      this.setData({title,tip,button:button||"",busy:false});
      if(["payment","refund"].includes(state))this.timer=setTimeout(()=>this.refresh(),8000);
    }
  };
}
export async function preview({dir,appid,env,batch,start,order,until,version="05"}){
  const phone=dir+"/phone";
  assert(/^[A-Za-z0-9_:.\\/-]+$/.test(phone));
  const files={
    "project.config.json":JSON.stringify({appid,compileType:"miniprogram",libVersion:"3.15.2",
      miniprogramRoot:"mini/",projectname:"P5OwnerReceipt"+version,setting:{es6:true}}),
    "mini/app.js":'App({onLaunch(){wx.cloud.init({env:'+JSON.stringify(env)+',traceUser:false});}});',
    "mini/app.json":JSON.stringify({pages:["pages/check"],window:{navigationBarTitleText:"宠速星 · 模拟付款 "+version,
      navigationBarBackgroundColor:"#ffcd28",navigationBarTextStyle:"black"}}),
    "mini/pages/check.js":"Page(("+page.toString()+")("+JSON.stringify({batch,order,until,end:start+7200000})+"));",
    "mini/pages/check.wxml":'<view class="card"><view class="tag">店主验收　·　模拟付款</view>'+
      '<view class="title">{{title}}</view><view class="tip">{{tip}}</view>'+
      '<view class="bill">模拟付款 ¥0.01<view class="total">模拟全额退款<text>¥0.01</text></view></view>'+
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
}
