import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {storePhone} from "./checkout_p5_store.mjs";

const files=await storePhone({appid:"wx"+"1".repeat(16),env:"shop-offline"},
  {phone:"13800000000",wechat:"test-shop",cardImage:Buffer.from("test")});
const accepted=new Map();
// Only page logic from the local reference. Both runs use the synthetic build's
// source and lookup modules, with no project settings or live connection.
for(const name of ["pages/home","pages/catalog","pages/cart","app","checkout_scan"]){
  const path="mini/"+name+".js";
  try{
    accepted.set(path,await readFile(new URL("../../outputs/checkout_store_F4XCox/phone/"+path,import.meta.url),"utf8"));
  }catch(error){
    if(error.code!=="ENOENT")throw error;
    accepted.clear();
    break;
  }
}
const id=n=>"p-"+String(n).padStart(39,"0");
const scene=n=>"t2_"+"x".repeat(19)+n;
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function device(overrides){
  const pages={},queue=[],calls=[],writes=[],bindings=[id(0),id(1)];
  let app;
  const row=n=>({id:id(n),name:"商品"+n,quantity:8,inStock:true,originalPrice:3,
    thumb:"https://example.test/"+n,variants:[{id:id(n),spec:"小",inStock:true}]});
  const wx={getStorageSync(){},
    switchTab(){},cloud:{init(){},async callFunction({data}){
    calls.push(data);
    await new Promise(resolve=>queue.push(resolve));
    const result={batch:"2026-12-24",revision:"a".repeat(64)};
    const find=key=>row(Number(key.slice(2)));
    if(data.action==="list"){
      const count=5;
      Object.assign(result,{categories:["猫粮"],nextOffset:data.offset+count,
        items:Array.from({length:count},(_,i)=>row(data.offset+i))});
    }
    else if(data.action==="detail")result.item={...find(data.id),gallery:["https://example.test/a","https://example.test/b"]};
    else if(data.action==="lookup")result.id=bindings[Number(data.scene.at(-1))];
    else if(data.action==="quote")result.items=data.ids.map(key=>{
      const {variants,thumb,...item}=find(key);
      return {...item,thumb:data.photos?thumb:""};
    });
    else throw Error("unexpected call");
    return {result};
  }}};
  const modules={checkout_p5_cart:()=>({}),contact:{store:{address:"test"}},share:{register:(name,page)=>{
    pages[name]=Object.assign(page,{setData(patch){
      writes.push(structuredClone(patch));
      for(const [key,value] of Object.entries(patch)){
        const m=key.match(/^(hot|items|lines)\[(\d+)\]$/);
        if(m)this.data[m[1]][+m[2]]=value;
        else if(key==="detail.images")this.data.detail.images=value;
        else this.data[key]=value;
      }
    }});
  }}};
  for(const name of ["source","checkout_unit","wallet","basket","checkout_lookup","checkout_scan","app","pages/home","pages/catalog","pages/cart"]){
    const path="mini/"+name+".js",mod={exports:{}};
    new Function("module","require","wx","getApp","App",overrides.get(path)??files.get(path))(
      mod,k=>modules[k.split("/").pop()]||{},wx,()=>app,a=>app=a);
    modules[name]=mod.exports;
  }
  app.useSource(modules.source.selectSource());
  Object.assign(app,{overlay(){},syncPage(){},saveDisplay(){},searchTags(){return [];},
    applyLine(key,by,min,p){this.lines[key]=(this.lines[key]||0)+by;this.snapshots[key]=p;}});
  const reader=modules.checkout_scan.scanner(app,modules.checkout_lookup);
  // A wave releases every request currently in flight, then drains microtasks.
  async function measure(task){
    calls.length=writes.length=0;
    const pending=task();
    let ms=0;
    await tick();
    while(queue.length){
      ms+=80;
      assert.ok(ms<1000);
      queue.splice(0).forEach(done=>done());
      await tick();
    }
    const value=await pending;
    return {value,ms,requests:calls.length,updates:writes.length,bytes:Buffer.byteLength(JSON.stringify(writes))};
  }
  return {app,...pages,bindings,calls,measure,queue,writes,scan:n=>reader.begin("cart")(scene(n))};
}

test("首页正常分页，切页重返同图刷新不再等待首排图片回调",async()=>{
  const d=device(files);
  await d.measure(()=>d.home.onLoad());
  assert.deepEqual(d.calls.map(c=>c.offset),[0,5]);
  assert.ok(d.calls.every(c=>!("firstPair" in c)));
  assert.equal(d.writes.find(w=>w.hot)?.hot.length,5);
  const cards=structuredClone(d.home.data.hot);
  d.home.onHide();
  d.writes.length=0;
  await d.home.onLoad();
  assert.deepEqual(d.home.data.hot,cards);
  assert.ok(d.writes.every(p=>!("photoState" in p)&&!("cachedRow" in p)));
  const view=files.get("mini/pages/home.wxml");
  assert.match(view,/loading && !hot.length/);
  assert.doesNotMatch(view,/photoState|firstPhoto|cachedRow|index < 2/);
  assert.match(view,/lazy-load="{{!\(index < 5\)}}"/);
});

test("首屏先于次页渲染；同查询刷新时不先清空已有卡片",async()=>{
  const {home,catalog,measure,queue,calls}=device(files);
  const pending=home.onLoad();
  assert.equal(calls[0].mode,"hot");
  queue.shift()();
  await tick();
  assert.equal(home.data.hot.length,5);
  assert.equal(home.data.loading,true);
  queue.shift()();
  await pending;
  assert.equal(home.data.hot.length,10);
  await measure(()=>catalog.load(0));
  assert.equal(catalog.data.items.length,5);
  calls.length=0;
  await measure(()=>catalog.load(5));
  assert.equal(calls.length,0);
  assert.equal(catalog.data.items.length,10);
  const update=catalog.load(0);
  assert.equal(catalog.data.items.length,10);
  await update;
  assert.equal(catalog.data.items.length,5);
});

test("只把同款高清图的加载完成当作切换信号，排除小图和迟到图片",async()=>{
  const {catalog,measure}=device(files);
  await measure(()=>catalog.load(0));
  const open=n=>catalog.open({currentTarget:{dataset:{id:id(n)}}});
  await measure(()=>{
    const task=open(0);
    assert.equal(catalog.data.detail.preview,undefined);
    assert.deepEqual(catalog.data.detail.images,[]);
    return task;
  });
  const image=(sku,type,url=catalog.data.detail.images[0])=>
    catalog.mainImage({type,currentTarget:{dataset:{sku,url}}});
  image(id(0),"error");
  assert.equal(catalog.data.mainReady,false);
  await measure(()=>open(1));
  image(id(0),"load");
  image(id(1),"load",catalog.data.detail.images[1]);
  assert.equal(catalog.data.mainReady,false);
  image(id(1),"load");
  assert.equal(catalog.data.mainReady,true);
  assert.equal(catalog.data.detail.preview,undefined);
  assert.doesNotMatch(files.get("mini/pages/catalog.wxml"),/detail\.preview/);
});

test("聊天分享只用对应商品的主图，保持比例居中，错误、店铺和朋友圈使用原封面",async()=>{
  const mod={},draws=[];
  let page,src;
  const node={getContext:()=>({fillRect(){},drawImage(...args){draws.push(args.slice(1));}}),
    createImage:()=>({width:400,height:800,set src(value){src=value;this.onload();}})};
  const wx={canvasToTempFilePath(o){
    assert.equal(o.fileType,"jpg");
    o.success({tempFilePath:"wxfile://tmp/example.jpg"});
  }};
  new Function("module","require","Page","wx",files.get("mini/share.js"))(
    mod,()=>({idPattern:/^p-\d{39}$/}),p=>page=p,wx);
  mod.exports.register("catalog",{});
  page.createSelectorQuery=()=>({select:()=>({node:cb=>({exec:()=>cb({node})})})});
  page.data={detail:{id:id(2),name:"商品",images:["https://example.test/2.webp"]}};
  const card=await page.onShareAppMessage().promise;
  assert.equal(card.imageUrl,"wxfile://tmp/example.jpg");
  assert.equal(card.path,"/pages/catalog?item="+id(2));
  assert.equal(src,page.data.detail.images[0]);
  assert.deepEqual(draws,[[180,0,240,480]]);
  assert.equal(page.onShareTimeline().imageUrl,"/share_timeline_400.jpg");
  wx.canvasToTempFilePath=o=>o.fail();
  assert.equal((await page.onShareAppMessage().promise).imageUrl,"/share_friends.jpg");
  page.data={};
  assert.equal(page.onShareAppMessage().imageUrl,"/share_friends.jpg");
});

test("首页去重后按游标补足；切换规格时迟到的详情不能抢回弹窗",async()=>{
  const {home,catalog,measure,calls}=device(files);
  Object.assign(home,{cursor:{mode:"hot",offset:10},seen:new Set([id(10)]),catalogWarmed:true});
  await measure(()=>home.more());
  assert.deepEqual(calls.map(c=>c.offset),[10,15,20]);
  assert.equal(home.data.hot[0].id,id(11));
  const open=n=>catalog.open({currentTarget:{dataset:{id:id(n)}}});
  await measure(()=>Promise.all([open(3),open(4)]));
  assert.equal(catalog.data.detail.id,id(4));
  assert.equal(catalog.data.opening,false);
});

async function sample(overrides){
  const {home,catalog,app,calls,measure,scan,bindings}=device(overrides);
  Object.assign(home,{cursor:{mode:"hot",offset:10},seen:new Set(),catalogWarmed:true});
  const more=await measure(()=>home.more());
  assert.deepEqual(home.data.hot.map(p=>p.id),Array.from({length:10},(_,i)=>id(i+10)));
  const list=await measure(()=>{
    app.browse({category:"猫粮"});
    return catalog.onShow();
  });
  assert.equal(calls.length,1);
  assert.equal(calls[0].category,"猫粮");
  assert.equal(catalog.data.items[0].photo,"https://example.test/0");
  assert.equal(catalog.data.category,"猫粮");
  const open=()=>catalog.open({currentTarget:{dataset:{id:id(0)}}});
  await measure(open);
  catalog.close();
  const detail=await measure(open);
  assert.deepEqual(catalog.data.detail.images,["https://example.test/a","https://example.test/b"]);
  assert.equal(catalog.data.detail.variants[0].spec,"小");
  await measure(()=>scan(0));
  await measure(()=>scan(1));
  const repeat=await measure(()=>scan(0));
  assert.equal(repeat.value.qty,2);
  assert.deepEqual(calls.map(c=>c.action).sort(),["lookup","quote"]);
  bindings[0]=id(2);
  const rebound=await measure(()=>scan(0));
  assert.equal(rebound.value.id,id(2));
  assert.ok(calls.some(c=>c.action==="quote"&&c.ids.includes(id(2))));
  const cold=device(overrides);
  cold.app.lines={[id(5)]:1};
  cold.cart.details=new Map();
  const cart=await cold.measure(()=>cold.cart.reload());
  assert.equal(cold.cart.data.lines[0].photo,"https://example.test/5");
  assert.equal(cold.cart.data.total,"3.00");
  assert.equal(cold.calls[0].photos,true);
  await cold.measure(()=>cold.cart.reload());
  assert.deepEqual(cold.calls.map(c=>[c.action,c.photos]),[["quote",false]]);
  return {more,list,detail,cart,repeat};
}

test("候选翻页、分类、详情与交错扫码：同一波请求，换绑重核",async t=>{
  const after=await sample(files);
  assert.deepEqual([after.more.requests,after.more.ms,after.detail.updates,after.repeat.ms],[2,80,1,80]);
  if(!accepted.size)return t.diagnostic("未提供本机验收包，仅校验候选");
  const before=await sample(accepted);
  for(const key of Object.keys(after)){
    const a=before[key],b=after[key];
    t.diagnostic(key+": requests "+a.requests+"→"+b.requests+", virtual ms "+a.ms+"→"+b.ms+
      ", setData "+a.updates+"→"+b.updates+", bytes "+a.bytes+"→"+b.bytes);
    assert.ok(b.requests<=a.requests);
  }
  assert.ok(after.more.ms<before.more.ms && after.repeat.ms<before.repeat.ms);
  assert.ok(after.detail.bytes<before.detail.bytes && after.list.bytes<before.list.bytes);
});
