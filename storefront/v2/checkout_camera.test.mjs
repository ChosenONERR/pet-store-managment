import test from "node:test";
import assert from "node:assert/strict";
import {posix} from "node:path";
import {cameraDemo} from "./checkout_camera.mjs";
import {readFile} from "node:fs/promises";
import {checkedHistory} from "./checkout_baseline.mjs";
import {openPilot} from "./checkout_labels.mjs";

// Exercise the generated app and original cart/catalog, not a copy of their state machines.
const files=await cameraDemo();
const pilotName=process.env.CHECKOUT_PILOT;
if(pilotName)test("本机试点逐个回放：外扫规格、车内扫码、单价、单位、撤销及包隔离",async()=>{
  assert(/^pilot\d{2,6}$/.test(pilotName));
  const {history}=await checkedHistory();
  const file=new URL("../../outputs/checkout_p2_"+pilotName+"/trial.json",import.meta.url);
  const pilot=openPilot(JSON.parse(await readFile(file,"utf8")),history);
  const rows=pilot.changes();
  assert.equal(rows.length,12);
  const {app,visit,calls}=host(pilot.resolve);
  const catalog=visit("catalog"),cart=visit("cart");
  for(const {scene,current,flags} of rows){
    assert(current&&!flags.includes("stock"));
    assert(![...files.values()].some(v=>typeof v==="string"&&v.includes(scene)));
    const product=pilot.resolve(scene).product;
    app.source.detail=id=>id===product.id?product:null;
    app.onShow({path:"pages/catalog",query:{scene}});
    await catalog.onShow();
    assert(catalog.data.detail?.id===product.id&&catalog.data.detail.spec===current.spec);
    assert.equal(catalog.data.detail.saleUnit,current.unit);
    assert.equal(Object.keys(app.lines).length,0);
    catalog.onHide();
    await cart.onShow();
    cart.scanNext();
    await calls.shift().success({result:scene});
    await tick();
    assert.equal(cart.data.total,(current.cents*(product.minimum||1)/100).toFixed(2));
    assert.equal(cart.data.lines[0].saleUnit,current.unit);
    assert(cart.data.scanMessage.endsWith(current.unit));
    cart.undoScan();
    await tick();
    assert.equal(cart.data.units,0);
    cart.onHide();
  }
});
const scene=n=>"t2_demo_"+String(n).padStart(15,"0");
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function host(lookup){
  const modules=new Map(),calls=[],messages=[];
  if(lookup)modules.set("mini/checkout_lookup.js",lookup);
  let app,page;
  const wx={getStorageSync(){},setStorageSync(){},showToast:e=>messages.push(e.title),
    scanCode:opts=>calls.push(opts),switchTab(){}};
  function load(path){
    if(modules.has(path))return modules.get(path);
    assert(files.has(path),path);
    const mod={exports:{}};
    new Function("module","require","App","Page","getApp","wx",files.get(path))(mod,
      name=>load(posix.join(posix.dirname(path),name+".js")),a=>app=a,p=>page=p,()=>app,wx);
    modules.set(path,mod.exports);
    return mod.exports;
  }
  load("mini/app.js");
  app.onLaunch({});
  const visit=name=>{
    load("mini/pages/"+name+".js");
    page.setData=function(patch){
      for(const [key,value] of Object.entries(patch)){
        const m=key.match(/^(items|lines)\[(\d+)\]$/);
        if(m)this.data[m[1]][Number(m[2])]=value;
        else this.data[key]=value;
      }
    };
    return page;
  };
  return {app,visit,calls,messages,wx};
}

test("冷、热启动按规格打开详情，不静默加购，扫码优先于混入的分享参数",async()=>{
  const {app,visit,messages}=host();
  const catalog=visit("catalog");
  for(const n of [2,1]){
    const query={scene:scene(n),item:"p-"+"3".padStart(39,"0")};
    app.onShow({path:"pages/catalog",query});
    if(n===2)catalog.onLoad(query);
    await catalog.onShow();
    assert.equal(catalog.data.detail.spec,n===2?"1.5kg":"500g");
    assert.deepEqual(app.lines,{});
  }
  app.onShow({path:"pages/catalog",query:{scene:"KW5001"}});
  await catalog.onShow();
  assert.equal(catalog.data.detail,null);
  assert.match(messages.at(-1),/价签/);
});

test("购物车按钮防连点、支持路径和普通码、遵循库存、撤销并刷新合计",async()=>{
  const {visit,calls}=host();
  const cart=visit("cart");
  await cart.onShow();
  cart.scanNext();cart.scanNext();
  assert.equal(calls.length,1);
  const first=calls.shift();
  assert(first.onlyFromCamera);
  await Promise.all([first.success({path:"pages/catalog?scene="+scene(1)}),first.success({result:scene(1)})]);
  await tick();
  assert.equal(cart.data.total,"19.90");
  cart.scanNext();
  await calls.shift().success({result:scene(1)});
  await tick();
  assert.equal(cart.data.total,"39.80");
  cart.undoScan();
  await tick();
  assert.equal(cart.data.total,"19.90");
  assert(!cart.data.canUndo);
  for(const input of [{result:scene(6)},{path:"pages/home",result:scene(1)},{result:"abc"}]){
    cart.scanNext();
    await calls.shift().success(input);
    assert.equal(cart.data.units,1);
    assert(!cart.data.scanning);
  }
});

test("取消、相机失败、切走后回调和迟到的详情均不改状态",async()=>{
  let finish;
  const {visit,calls,app}=host(()=>new Promise(r=>finish=r));
  const cart=visit("cart");
  await cart.onShow();
  cart.scanNext();await calls.shift().fail({errMsg:"scanCode:fail cancel"});
  assert(!cart.data.scanning&&!cart.data.scanMessage);
  cart.scanNext();await calls.shift().fail({errMsg:"fail"});
  assert.match(cart.data.scanMessage,/权限/);
  cart.scanNext();
  const waiting=calls.shift().success({result:scene(1)});
  cart.onHide();
  const product=app.source.detail("p-"+"1".padStart(39,"0"));
  finish({state:"ok",product});
  await waiting;
  assert.deepEqual(app.lines,{});
  const catalog=visit("catalog");
  app.onShow({path:"pages/catalog",query:{scene:scene(1)}});
  const pending=catalog.onShow();
  catalog.onHide();
  finish({state:"ok",product});
  await pending;
  assert.equal(catalog.data.detail,null);
});

test("相机隐藏购物车，返回前后收到结果均只加一并弹详情",async()=>{
  for(const early of [true,false]){
    const {visit,calls,messages}=host();
    const cart=visit("cart");
    await cart.onShow();
    cart.scanNext();cart.onHide();
    const respond=()=>calls[0].success({result:scene(1)});
    if(early)await respond();
    await cart.onShow();
    await respond();await tick();
    assert.equal(cart.data.scanItem.qty,1);
    assert.equal(cart.data.scanItem.spec,"500g");
    assert.equal(messages.at(-1),"已加入购物车");
    cart.closeScan();
    assert.equal(cart.data.units,1);
  }
});
test("扫码详情使用全部商品同款遮罩，面板在上，两处详情都有主图区域",()=>{
  const markup=files.get("mini/pages/cart.wxml").split('<block wx:if="{{scanItem}}">')[1].split("</block>")[0];
  const css=files.get("mini/app.wxss");
  const layers=classes=>{
    let layer=0;
    for(const [,selectors,body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)){
      const value=body.match(/z-index:\s*(\d+)/);
      if(value&&selectors.split(",").some(s=>classes.includes(s.trim())))layer=Number(value[1]);
    }
    return layer;
  };
  assert(markup.includes('class="sheet spec-sheet scan-sheet"'));
  assert(markup.includes('class="mask" catchtap="closeScan"'));
  assert(layers([".sheet",".spec-sheet",".scan-sheet"])>layers([".mask"]));
  assert.match(css,/\.mask\s*\{[^}]*background:rgba\(20,12,4,\.42\)/);
  assert(markup.includes('sku="{{scanItem.id}}"'));
  assert(files.get("mini/pages/catalog.wxml").includes('sku="{{detail.id}}"'));
  assert(files.get("mini/checkout_cover.wxml").includes("🐾"));
  const actions=markup.split('class="sheet spec-sheet scan-sheet"')[1];
  for(const key of ["closeScan","undoScan","scanNext"])assert(actions.includes('bindtap="'+key+'"'));
});

test("商品主图的定位和透明度不能命中店标、轮播等普通图片",async()=>{
  const files=await cameraDemo();
  const css=files.get("mini/checkout_cover.wxss");
  for(const [,selector] of css.matchAll(/([^{}]+)\{[^{}]*\}/g))
    assert.match(selector.trim(),/^(?::host|\.checkout-cover-[a-z-]+)$/);
  assert.match(css,/\.checkout-cover-loading\s*\{[^}]*opacity:\s*0/);
  const markup=files.get("mini/checkout_cover.wxml");
  assert(markup.includes('class="checkout-cover-photo {{loaded?\'\':\'checkout-cover-loading\'}}"'));
  for(const key of ["mini/contact.wxml","mini/pages/home.wxml"])
    assert(!files.get(key).includes("checkout-cover-loading"));
});

test("主图只取已验收商品，按版本和规格校验，断网不影响原价及试点查找",async()=>{
  const product={id:"a",spec:"30 根",code:"5002",originalPrice:22.99};
  const code=(await readFile(new URL("checkout_p2_source.js",import.meta.url),"utf8"))
    .replace("P2_UNTIL",String(Date.now()+60000)).replace("P2_REVISION","matched");
  for(const failure of ["","revision","sku","unit","code","offline","missing"]){
    const m={exports:{}};
    const calls=[];
    const cloud={init(){},async callFunction({name,data}){
      if(name==="checkoutP2Trial")return {result:{items:[product]}};
      assert.equal(name,"shelfCustomer");
      calls.push(data.action);
      if(failure==="offline")throw Error("offline");
      const item={...product,originalPrice:1,thumb:"https://example.org/small",gallery:["https://example.org/main"]};
      if(failure==="missing"){item.gallery=[];item.thumb="";}
      if(failure==="sku")item.id="b";
      if(failure==="unit")item.spec="1 根";
      if(failure==="code")item.code="5001";
      return {result:{revision:failure==="revision"?"other":"matched",item,items:[item]}};
    }};
    new Function("module","wx",code)(m,{cloud});
    const source=m.exports.selectSource();
    assert.equal(await source.cover("outside",true),"");
    assert.equal(await source.cover("a",true),failure?"":"https://example.org/main");
    assert.equal(await source.cover("a",false),failure?"":"https://example.org/small");
    assert.deepEqual(calls,["detail","quote"]);
    assert.equal((await source.detail("a")).originalPrice,22.99);
  }
});

test("切换规格后忽略前次图片，加载失败时显示脚印",async()=>{
  let component;
  const pending=new Map();
  const source={cover:id=>new Promise(resolve=>pending.set(id,resolve))};
  new Function("Component","getApp",files.get("mini/checkout_cover.js"))(c=>component=c,()=>({source}));
  const ctx={data:{},setData(patch){Object.assign(this.data,patch);}};
  const change=async id=>{
    ctx.data.sku=id;
    component.observers["sku,large"].call(ctx,id,true);
    await tick();
  };
  await change("first");
  await change("next");
  pending.get("first")("old");
  pending.get("next")("current");
  await tick();
  const event=sku=>({currentTarget:{dataset:{sku}}});
  component.methods.readyImage.call(ctx,event("next"));
  component.methods.failedImage.call(ctx,event("first"));
  assert.equal(ctx.data.src,"current");
  assert(ctx.data.loaded);
  component.methods.failedImage.call(ctx,event("next"));
  assert(!ctx.data.src&&!ctx.data.loaded);
});

test("游客工程保留五个标签页和分享入口，不含云函数或本机试点文件",()=>{
  assert.equal(JSON.parse(files.get("project.config.json")).appid,"touristappid");
  assert.equal(JSON.parse(files.get("mini/app.json")).tabBar.list.length,5);
  assert.match(files.get("mini/share.js"),/onShareTimeline/);
  assert.match(files.get("mini/pages/cart.wxml"),/bindtap="scanNext"/);
  assert(![...files.keys()].some(k=>/trial.json|functions\//.test(k)));
});
