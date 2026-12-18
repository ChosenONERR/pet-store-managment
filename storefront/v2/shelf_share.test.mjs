import test from "node:test";
import assert from "node:assert/strict";
import {posix} from "node:path";
import {customerPhone} from "./shelf_customer.mjs";
import {withSharing} from "./shelf_share.mjs";

const original=await customerPhone({appid:"wx"+"b".repeat(16),env:"xingban-pet-"+"b".repeat(17)},"customers");
const files=await withSharing(original);
const id="p-"+"1".repeat(39), other="p-"+"2".repeat(39);
const storeTitle="常平宠速星｜宠物用品，一站购齐";
const pages=JSON.parse(files.get("mini/app.json")).pages;
function phone(scene=1007,owner) {
  const seen=new Map(), calls=[], tips=[], tabs=[];
  let app, page;
  const wx={
    getStorageSync(){},showToast:({title})=>tips.push(title),
    switchTab:({url})=>tabs.push(url)
  };
  function load(name) {
    if (owner && name==="mini/owner.js") return owner;
    if(seen.has(name)) return seen.get(name);
    const mod={exports:{}};
    const require=path=>load(posix.join(posix.dirname(name),path.replace(/\.js$/,""))+".js");
    const file=files.get(name);
    assert.equal(typeof file,"string",name);
    new Function("Page","App","require","module","wx","getApp",file)(
      p=>page=p,a=>app=a,require,mod,wx,()=>app);
    seen.set(name,mod.exports);
    return mod.exports;
  }
  load("mini/app.js");
  app.onLaunch({scene});
  app.source={list:async()=>{calls.push("list");return {items:[],nextOffset:null};},
    detail:async key=>{calls.push(key);return key===id ? {id,name:"猫粮",spec:"2kg",inStock:true,originalPrice:28}:null;}};
  return {app,calls,tips,tabs,wx,open(route){
    load("mini/"+route+".js");
    page.setData=patch=>Object.assign(page.data,patch);
    return page;
  }};
}

test("首页到店礼先看规则，取消不复制，朋友圈不触发",()=>{
  const {open,wx,app}=phone(1007,{phone:"mock",wechat:"test-shop",card:"/mock.png"});
  const home=open("pages/home");
  let copies=0;
  wx.setClipboardData=({data})=>{assert.equal(data,"test-shop");copies++;};
  home.showVisitGift();
  assert(home.data.giftOpen && app.sheetOpen);
  home.closeVisitGift();
  assert(!home.data.giftOpen && !app.sheetOpen);
  home.copyGiftWechat();
  assert.equal(copies,0);
  home.showVisitGift();
  home.copyGiftWechat();
  assert.equal(copies,1);
  home.closeVisitGift();
  app.singlePage=true;
  home.showVisitGift();
  assert(!home.data.giftOpen);
  const markup=files.get("mini/pages/home.wxml");
  assert.doesNotMatch(markup,/首次|任选|二选一/);
  assert.match(markup,/养猫送猫条 ×2.*养狗送狗条 ×2/);
  assert.match(markup,/两份都送/);
  assert.match(markup,/每次到店免费领/);
  assert.equal(files.get("mini/treats.jpg").readUInt16BE(),0xffd8);
  const slider=markup.match(/<swiper [\s\S]*?<\/swiper>/)[0];
  assert.match(slider,/<swiper-item wx:if="{{hasContact}}" bindtap="showVisitGift"[\s\S]*gift.jpg[\s\S]*wx:for="{{banners}}"/);
  assert.equal(markup.match(/bindtap="showVisitGift"/g).length,1);
  assert.equal(files.get("mini/banners/gift.jpg").readUInt16BE(),0xffd8);
  assert.deepEqual(home.data.banners.map(b=>b.key),["snack","food","care"]);
});
test("五页好友和朋友圈使用独立本地封面，购物车、心愿、搜索及原始参数不出现在分享中",()=>{
  assert.equal(pages.length,5);
  for(const route of pages) {
    const page=phone().open(route);
    Object.assign(page.data,{q:"用户搜索",wish:"留言",lines:[id],detail:{id,name:"误用"}});
    if(route==="pages/catalog")page.data.detail=null;
    const friend=page.onShareAppMessage({from:"menu"});
    assert.deepEqual(friend,{title:storeTitle+"\n正品可查，用心守护每一份陪伴。",
      path:"/pages/home",imageUrl:"/share_friends.jpg"});
    const moments=page.onShareTimeline();
    assert.deepEqual(moments,{title:storeTitle,query:"share=shop",imageUrl:"/share_timeline_400.jpg"});
    for(const {imageUrl} of [friend,moments])assert.equal(files.get("mini"+imageUrl).readUInt16BE(),0xffd8);
    assert.match(files.get("mini/"+route+".wxml"),/wx:if="{{singlePage}}"/);
  }
  assert.match(files.get("mini/pages/catalog.wxml"),/open-type="share"/);
  assert(!original.has("mini/share.js"));
  for(const name of ["source.js","basket.js","owner.js","contact.js"])
    assert.equal(files.get("mini/"+name),original.get("mini/"+name));
});
test("朋友圈缩略图为小尺寸基线 JPEG，单页导航不覆盖插画，完整模式不变",()=>{
  const thumb=files.get("mini/share_timeline_400.jpg");
  const start=thumb.indexOf(Buffer.from([0xff,0xc0]));
  assert(start>0 && thumb.length<64*1024);
  assert.deepEqual([thumb.readUInt16BE(start+5),thumb.readUInt16BE(start+7)],[400,400]);
  assert(!files.has("mini/share_timeline.jpg"));
  assert.deepEqual(JSON.parse(files.get("mini/app.json")),{
    ...JSON.parse(original.get("mini/app.json")),singlePage:{navigationBarFit:"squeezed"}
  });
  for(const page of pages)
    assert.match(files.get("mini/"+page+".wxml"),/class="share-cover" src="\/share_friends.jpg" mode="aspectFit"/);
});
test("规格分享只传页面标识，冷启动重取详情，切规格后按新标识分享，关闭后重回店铺",async()=>{
  const sender=phone().open("pages/catalog");
  sender.data.detail={id,name:"猫粮",spec:"2kg",price:"0.01",thumb:"https://example.invalid/private"};
  const card=sender.onShareAppMessage({from:"button"});
  assert.equal(card.path,"/pages/catalog?item="+id);
  assert.equal(card.title,"常平宠速星｜猫粮 · 2kg");
  assert.equal(sender.onShareTimeline().query,"item="+id);
  sender.data.detail.id=other;
  assert.equal(sender.onShareAppMessage().path,"/pages/catalog?item="+other);
  sender.close();
  assert.equal(sender.onShareAppMessage().path,"/pages/home");
  const {open,calls}=phone();
  const receiver=open("pages/catalog");
  receiver.onLoad({item:id,foo:"junk"});
  await receiver.onShow();
  assert.deepEqual(calls,["list",id]);
  assert.equal(receiver.data.detail.price,"28.00");
  receiver.close();
  assert.equal(receiver.data.detail,null);
});
test("重新进入、无效参数与已下架规格都不显示错误售价",async()=>{
  const {app,calls,tips,open}=phone();
  const page=open("pages/catalog");
  page.onLoad({item:id+"&private=1"});
  await page.onShow();
  assert.deepEqual(calls,["list"]);
  app.onShow({path:"pages/catalog",query:{item:other}});
  await page.onShow();
  assert.equal(page.data.detail,null);
  assert.deepEqual(tips,["商品已下架"]);
  assert.equal(app.route,null);
});
test("朋友圈单页不拉商品、心愿或购物车；从私有页的店铺卡片进入完整小程序时去首页",async()=>{
  for(const route of pages) {
    const {open,calls,tabs}=phone(1154);
    const page=open(route);
    await page.onLoad({item:id,share:"shop"});
    await page.onShow();
    assert.equal(page.data.singlePage,true);
    assert.match(page.data.shopAddress,/绿地商业广场4栋114室/);
    assert.deepEqual([calls,tabs],[[],[]]);
  }
  for(const name of ["cart","wish"]) {
    const {open,tabs}=phone();
    open("pages/"+name).onLoad({share:"shop"});
    assert.deepEqual(tabs,["/pages/home"]);
  }
});
