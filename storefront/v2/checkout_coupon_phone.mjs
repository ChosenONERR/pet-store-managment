import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
const load=name=>readFile(new URL(name,import.meta.url),"utf8");

// Bundle rules into the offline demo; never copy the desk's user/claim records.
export async function withCoupons(original,items){
  const files=new Map(original);
  const rules=await load("checkout_coupons.mjs");
  const offers=items.map(({id,type,min,value,cap,limit,per,start,end,useStart,useEnd,paused,show,stack})=>
    ({id,type,min,value,cap,limit,per,start,end,useStart,useEnd,paused,show,stack}));
  files.set("mini/demo_wallet.js",rules.replace(/^export /gm,"")+"\nconst campaigns="+JSON.stringify(offers)+";\n"+await load("checkout_coupon_wallet.js"));
  const app=JSON.parse(files.get("mini/app.json"));
  app.pages.push("pages/coupons");
  files.set("mini/app.json",JSON.stringify(app));
  files.set("mini/pages/coupons.json",JSON.stringify({navigationStyle:"default",navigationBarTitleText:"全店优惠券 · 模拟"}));
  for(const ext of ["js","wxml"])files.set("mini/pages/coupons."+ext,await load("checkout_coupon_page."+ext));
  files.set("mini/app.wxss",files.get("mini/app.wxss")+"\n"+await load("checkout_coupon_page.wxss"));
  function edit(page,from,to){
    const key="mini/pages/"+page;
    const source=files.get(key);
    assert.equal(source.split(from).length,2,page);
    files.set(key,source.replace(from,()=>to));
  }
  edit("home.wxml",'  <view class="strip" bindtap="wish">找不到想要的？<text>写心愿　→</text></view>',"");
  const store='<template is="storeInfo" data="{{addressText:addressText,hasContact:hasContact}}"/>';
  edit("home.wxml",store,store+`
  <view class="trial-window" wx:if="{{coupons}}">
    <view class="trial-track {{coupons.duration?'trial-moving':''}}" style="width:{{coupons.width}}%;animation-duration:{{coupons.duration}}s">
      <view class="trial-group" wx:for="{{coupons.groups}}" wx:for-item="group" wx:key="*this">
        <view class="trial-slot" wx:for="{{coupons.cards}}" wx:key="id">
          <view class="trial-home trial-row" bindtap="openCoupons" data-tab="claim">
            <view class="trial-main">
              <view class="trial-title">{{item.title}}</view>
              <text>全店优惠 · {{item.claimed?'已领取':'模拟领券'}} ›</text>
            </view>
            <view class="trial-take" catchtap="openCoupons" data-tab="mine">我的券 ›</view>
          </view>
        </view>
      </view>
    </view>
  </view>`);
  edit("home.js","  onShow() {",`  openCoupons(e) {
    wx.navigateTo({url:"/pages/coupons?tab="+(e.currentTarget.dataset.tab==="mine"?"mine":"claim")});
  },
  onShow() {
    try { this.setData({coupons:require("../demo_wallet").summary()}); }
    catch { this.setData({coupons:null}); }`);
  // Both render() and the checkbox fast path use summarize(). Apply vouchers once here.
  const basket=files.get("mini/basket.js");
  const start=basket.indexOf("  return { lines, count, units, selected,");
  const end=basket.indexOf(" };",start);
  const detail=basket.indexOf('      + (item.spec || "") + " × "');
  const finish=basket.indexOf("\n}",detail);
  assert(start>0&&end>start&&detail>end&&finish>detail);
  files.set("mini/basket.js",basket.slice(0,start)+'  return require("./demo_wallet").bill('+
    basket.slice(start+"  return ".length,end+2)+")"+basket.slice(end+2,detail)+`
      + (item.spec ? "\\n   规格：" + item.spec : "")
      + "\\n   ¥" + item.price + " × " + item.qty + unit + " = ¥" + (Math.round(Number(item.price)*100)*item.qty/100).toFixed(2);
  });
  const coupons=result.couponLines.map(line=>"优惠券（"+line.label+"）：−"+line.amount);
  return ["你好，我想购买以下商品：", ...rows, "──────────────",
    "商品原价：¥"+result.original, "商品优惠："+(result.productSavings==="0.00"?"":"−")+"¥"+result.productSavings, ...coupons,
    "共省：¥"+result.savings, "共 "+result.count+" 件，预计应付：¥"+result.total].join("\\n");`+basket.slice(finish));
  edit("cart.wxml",`        <view class="bill-row">已优惠<text class="saving">{{savings === '0.00'?'':'−'}}¥{{savings}}</text></view>`,`
        <view class="bill-row">商品优惠<text class="saving">{{productSavings === '0.00'?'':'−'}}¥{{productSavings}}</text></view>
        <view class="bill-row" wx:for="{{couponLines}}" wx:key="label">优惠券（{{item.label}}）<text class="saving">−{{item.amount}}</text></view>
        <view wx:if="{{couponLines.length}}" class="bill-row">共优惠<text class="saving">¥{{savings}}</text></view>`);
  return files;
}
