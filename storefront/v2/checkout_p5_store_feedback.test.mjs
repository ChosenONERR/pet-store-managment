import test from "node:test";
import assert from "node:assert/strict";
import {storePhone} from "./checkout_p5_store.mjs";

const files=await storePhone({appid:"wx"+"1".repeat(16),env:"shop-offline"},
  {phone:"13800000000",wechat:"test-shop",cardImage:Buffer.from("test")});
const read=name=>files.get("mini/"+name);
function phone(callFunction){
  const app={syncPage(){},source:{}}, wx={cloud:{init(){},callFunction}};
  const modules={"../share":{register:(_,obj)=>modules.cart=obj},"../checkout_p5_cart":()=>({})};
  function load(name){
    const mod={};
    new Function("module","require","wx","getApp","setTimeout",read(name+".js"))(
      mod,k=>modules[k]||{},wx,()=>app,fn=>queueMicrotask(fn));
    return mod.exports;
  }
  modules["../cart_service"]=modules["./cart_service"]=load("cart_service");
  modules["../desk"]=load("desk");
  modules["../wallet"]=load("wallet");
  load("pages/cart");
  const cart=Object.assign(modules.cart,{readCart:modules.cart.reload,setData(p){Object.assign(this.data,p);},
    restoreCheckout(){},resumeScan(){},reload(){},render(){},closePick(){},pauseScan(){}});
  return {cart,app,service:modules["./cart_service"],source:load("source").selectSource()};
}
const flush=()=>new Promise(resolve=>setImmediate(resolve));

test("扫码图慢时先同步弹窗和购物车，图按规格返回，连扫重核库存，拒绝无效码",async()=>{
  const ids=["1","4"].map(n=>"p-"+n.repeat(39));
  const rows=ids.map((id,i)=>({id,code:i?"5004":"5001",name:"测试商品",spec:i?"L":"",
    originalPrice:i?13.32:35.34,quantity:2,inStock:true,shelf:5,variants:[],
    thumb:"https://example.test/t"+i,gallery:["https://example.test/g"+i]}));
  const calls=[],photos=[],storage=new Map(),modules={};
  let app,cart,camera,component,deny=false,holdQuote,holdWallet;
  const wx={getStorageSync:k=>storage.get(k),setStorageSync:(k,v)=>storage.set(k,structuredClone(v)),
    showToast(){},scanCode:o=>camera=o,cloud:{init(){},async callFunction({data}){
      calls.push(data.action);
      const find=id=>rows.find(r=>r.id===id);
      if(data.action==="lookup")return {result:deny?{denied:true}:{id:ids[Number(data.scene.at(-1))]}};
      const result={batch:"2026-12-24",revision:"a".repeat(64)};
      if(data.action==="detail"){
        await new Promise(done=>photos.push(done));
        result.item=find(data.id);
      }else if(data.action==="quote"){
        if(holdQuote)await holdQuote;
        assert.equal(data.photos,false);
        result.items=data.ids.map(id=>{
          const {gallery,variants,thumb,...row}=find(id);
          return row;
        });
      }else if(data.action==="myTickets"){
        if(holdWallet)await holdWallet;
        result.items=[];
      }
      else throw Error("unexpected request");
      return {result};
    }}};
  modules.share={register:(_,p)=>cart=p,enter(){}};
  modules.checkout_p5_cart=()=>({});
  for(const key of ["source","checkout_unit","cart_service","wallet","basket","checkout_lookup",
    "checkout_scan","checkout_camera","checkout_cover","app","pages/cart"]){
    const mod={exports:{}};
    new Function("module","require","wx","getApp","App","Component",read(key+".js"))(mod,
      k=>modules[k.split("/").pop()]||{},wx,()=>app,a=>app=a,c=>component=c);
    modules[key]=mod.exports;
  }
  app.useSource(modules.source.selectSource());
  const setData=function(patch){
    for(const [k,v] of Object.entries(patch)){
      const m=k.match(/^lines\[(\d+)\]$/);
      if(m)this.data.lines[+m[1]]=v;
      else this.data[k]=v;
    }
  };
  Object.assign(cart,{setData,updateHeader(){},restoreCheckout(){},closePick(){}});
  await cart.onShow();
  await flush();
  calls.length=0;
  const scan=i=>{
    cart.scanNext();
    return camera.success({result:"t2_"+"z".repeat(19)+i});
  };
  const first=scan(0);
  await flush();
  assert.equal(cart.data.scanItem?.code,"5001");
  assert.equal(cart.data.total,"35.34");
  assert.equal(cart.data.checking,false);
  assert.equal(calls.filter(x=>x==="quote").length,1);
  await first;
  const cover={setData,data:{sku:ids[0],large:true},...component.methods};
  const show=i=>{
    cover.data.sku=ids[i];
    component.observers["sku,large"].call(cover,ids[i],true);
  };
  show(0);
  await flush();
  await scan(1);
  show(1);
  await flush();
  assert.equal(photos.length,2);
  photos[1]();
  await flush();
  photos[0]();
  await flush();
  assert.equal(cover.data.src,rows[1].gallery[0]);
  assert.equal(await app.source.cover(ids[0],false),rows[0].thumb);
  cover.failedImage({currentTarget:{dataset:{sku:ids[1]}}});
  await flush();
  assert.equal(cover.data.src,"");
  assert.equal(cover.data.failed,true);
  assert.match(read("checkout_cover.wxml"),/加载中/);
  assert.ok(!JSON.stringify([...storage]).includes("https:"));
  assert.equal(cart.data.total,"48.66");
  calls.length=0;
  const next=scan(1);
  assert.deepEqual(calls.slice().sort(),["lookup","quote"]);
  await next;
  assert.equal(cart.data.scanItem.qty,2);
  assert.equal(cart.data.units,3);
  await scan(1);
  assert.match(cart.data.scanMessage,/余量不足/);
  calls.length=0;
  cart.scanNext();
  cart.onHide();
  await camera.success({result:"t2_"+"z".repeat(19)+"0"});
  cart.onShow();
  await flush();
  assert.equal(cart.data.units,4);
  assert.equal(calls.filter(x=>x==="quote").length,1);
  calls.length=0;
  cart.scanNext();
  cart.onHide();
  cart.onShow();
  await camera.fail({errMsg:"scanCode:fail cancel"});
  await flush();
  assert.equal(calls.filter(x=>x==="quote").length,1);
  deny=true;
  await scan(0);
  assert.equal(cart.data.scanItem,null);
  assert.equal(cart.data.units,4);
  deny=false;
  rows[0].quantity=3;
  const scene="t2_"+"z".repeat(19)+"0";
  const options={path:"pages/cart",scene:1047,query:{scene,scancode_time:"1"}};
  cart.onHide();
  calls.length=0;
  let releaseQuote,releaseWallet;
  holdQuote=new Promise(resolve=>releaseQuote=resolve);
  holdWallet=new Promise(resolve=>releaseWallet=resolve);
  app.onShow(options);
  const pending=cart.onShow();
  await flush();
  assert.equal(cart.data.scanItem.pending,true);
  assert.equal(cart.data.scanItem.id,ids[0]);
  assert.deepEqual(calls.sort(),["lookup","quote"]);
  assert.equal(cart.data.units,4);
  releaseQuote();
  await pending;
  assert.equal(cart.data.units,5);
  assert.equal(cart.data.scanItem.qty,3);
  assert.equal(cart.data.walletPending,true);
  assert.equal(calls.at(-1),"myTickets");
  releaseWallet();
  await flush();
  assert.equal(cart.data.walletPending,false);
  cart.onHide();
  calls.length=0;
  app.onShow(options);
  await cart.onShow();
  assert.equal(calls.includes("lookup"),false);
  app.onShow({...options,scene:1007});
  assert.equal(app.scanArrival,null);
  cart.undoScan();
  await flush();
  calls.length=0;
  holdQuote=new Promise(resolve=>releaseQuote=resolve);
  cart.scanNext();
  cart.onHide();
  cart.onShow();
  assert.equal(calls.includes("myTickets"),false);
  const cancel=camera.success({path:"pages/cart?scene="+scene});
  await flush();
  assert.equal(cart.data.scanItem.pending,true);
  cart.closeScan();
  releaseQuote();
  await cancel;
  await flush();
  assert.equal(cart.data.scanItem,null);
  assert.equal(cart.data.units,4);
});

test("回到购物车：核券和身份只查询一次，短暂故障自动恢复，店主入口不闪退",async()=>{
  let calls=0,owner=true;
  const {cart}=phone(async({data})=>{
    assert.equal(data.action,"myTickets");
    if(++calls===2)throw Error("offline");
    return {result:{items:[],canManage:owner}};
  });
  cart.onShow();
  await flush();
  assert.equal(calls,1);
  assert.equal(cart.data.deskAccess,true);
  cart.onHide();
  cart.onShow();
  assert.equal(cart.data.deskAccess,true);
  await flush();
  assert.equal(calls,3);
  assert.equal(cart.data.walletFailed,false);
  assert.equal(cart.data.walletPending,false);
  owner=false;
  cart.onShow();
  await flush();
  assert.equal(cart.data.deskAccess,false);
});

test("连续失败有限重试，网络恢复重查，明确拒绝清掉入口，提交、退款、领券均不重放",async()=>{
  let calls=0,mode="offline";
  const {cart,app,service}=phone(async()=>{
    calls++;
    if(mode==="offline")throw Error("offline");
    return {result:mode==="owner"?{items:[],canManage:true}:{denied:true}};
  });
  cart.onShow();
  await flush();
  assert.equal(calls,3);
  assert.equal(cart.data.walletFailed,true);
  mode="owner";
  app.refreshCart();
  await flush();
  assert.equal(cart.data.walletFailed,false);
  assert.equal(cart.data.deskAccess,true);
  mode="denied";
  cart.onShow();
  await flush();
  assert.equal(cart.data.deskAccess,false);
  assert.equal(calls,5);
  mode="offline";
  for(const action of ["submit","refundOrder","claimTicket"])await assert.rejects(service(action,{}));
  assert.equal(calls,8);
});

test("首页和购物车重叠时共享在途查询，不复用已完成的券余额",async()=>{
  let calls=0;
  const {service}=phone(async()=>{calls++;return {result:{items:[]}};});
  const read=()=>service("myTickets",{offset:0});
  await Promise.all([read(),read()]);
  assert.equal(calls,1);
  await read();
  assert.equal(calls,2);
});

test("购物车复用在内存中的商品图片，仍逐次请求报价；缺图时取图",async()=>{
  const {cart,app}=phone(()=>assert.fail());
  const reads=[],id="p-"+"2".repeat(39),thumb="https://example.test/2";
  Object.assign(app,{lines:{[id]:1},snapshots:{},remember(){},saveDisplay(){},
    source:{local:true,peek:()=>({thumb}),quote:async(ids,photos)=>{
      reads.push(photos);
      return new Map([[id,{stockOnly:true}]]);
    }}});
  cart.details=new Map();
  await cart.readCart();
  assert.equal(cart.photos.get(id),thumb);
  cart.expiry=0;
  app.source.peek=()=>null;
  await cart.readCart();
  assert.deepEqual(reads,[false,true]);
});

test("店主和顾客入口顺序、清空位置、心愿页及独立交货确认保留",()=>{
  const cart=read("pages/cart.wxml"),wish=read("pages/wish.wxml");
  assert.ok(read("pages/guide.wxml").includes("当前只能到店自提，配送服务正在开发中。"));
  for(const selector of [".cart-actions .orders-entry",".cart-tools .sort-shelf"])
    assert.ok(read("app.wxss").split(selector+" {").at(-1).split("}")[0].includes("background:#ffcd28"));
  assert.match(cart,/cart-top[\s\S]*deskAccess.*店主工作台.*我的订单[\s\S]*仅支持自提，配送服务正在开发中/);
  assert.match(cart,/cart-tools[\s\S]*按货架找货[\s\S]*清空购物车[\s\S]*basket-card/);
  assert.equal(cart.split("我的订单 ›").length,2);
  assert.ok(cart.includes('bindtap="orders">查看订单记录 ›'));
  assert.equal(cart.split('bindtap="clearCart"').length,2);
  assert.match(wish,/我们会竭尽全力满足您的需求~[\s\S]*提交心愿[\s\S]*直接联系店主[\s\S]*wish-footer.*<shop-privacy/);
  assert.match(read("pages/orders.wxml"),/item\.collected[\s\S]*wx:elif="{{shop && canPickup && item.paid}}".*bindtap="pickup">确认已交货/);
  assert.match(read("pages/orders.js"),/call\("confirmPickup",\{orderId:order\.id\}\)/);
});

test("首页与全部商品首屏同时起读，列表复用、版本切换失效，详情共享，购物车不缓存报价",async()=>{
  const calls=[],id="p-"+"1".repeat(39);
  let revision="a".repeat(64),price=3;
  const {source}=phone(async({data})=>{
    calls.push(data);
    const item={id,name:"粮",originalPrice:price,inStock:true,quantity:5,
      thumb:"https://example.test/1",variants:[],gallery:[]};
    return {result:{revision,batch:"2026-12-23",items:[item],item,nextOffset:null,categories:[]}};
  });
  let app;
  new Function("App","require","wx",read("app.js"))(value=>app=value,()=>({selectSource:()=>source}),{switchTab(){}});
  app.useSource=s=>app.source=s;
  app.onLaunch({scene:1154});
  assert.equal(calls.length,0);
  app.onLaunch({path:"pages/home"});
  assert.deepEqual(calls.map(c=>[c.mode,c.offset]),[["hot",0],["",0]]);
  const hot=()=>source.list({mode:"hot"});
  await hot();
  await hot();
  assert.equal(calls.length,2);
  assert.equal(source.peek(id).originalPrice,3);
  app.browse({id});
  await source.detail(id);
  assert.equal(calls.length,3);
  assert.equal((await source.quote([id])).get(id).originalPrice,3);
  price=5;
  revision="b".repeat(64);
  assert.equal((await source.quote([id])).get(id).originalPrice,5);
  assert.equal(source.peek(id),null);
  assert.equal((await hot()).items[0].originalPrice,5);
  assert.deepEqual(calls.map(c=>c.action),["list","list","detail","quote","quote","list"]);
});
