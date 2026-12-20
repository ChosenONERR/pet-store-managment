import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {scanner} from "./checkout_scan.js";
import {productKey} from "./data.mjs";

const scene="t2_"+"A".repeat(20);
const id=productKey("100001");
const product={id,name:"试点",spec:"2kg",inStock:true,quantity:3,originalPrice:12};
const found=(extra={})=>({state:"ok",product:{...product,...extra}});
function setup(resolve=async()=>found()) {
  const read=file=>readFileSync(new URL("../miniprogram/"+file+".js",import.meta.url),"utf8");
  const basket={exports:{}};
  new Function("module","require",read("basket"))(basket,()=>({find:()=>null}));
  let app;
  const wx={setStorageSync(){},getStorageSync(){},showToast(){}};
  new Function("App","wx","require",read("app"))(a=>app=a,wx,
    name=>name==="./basket"?basket.exports:{idPattern:/^p-\d{39}$/});
  app.useSource({local:true});
  return {app,...scanner(app,resolve)};
}

test("外扫仅展示详情；同一次返回两次只加一件，重新扫可再加，刷新后能撤销",async()=>{
  const {app,begin,undo}=setup();
  assert.equal((await begin("detail")(scene)).product.id,id);
  assert.deepEqual(app.lines,{});
  const once=begin("cart");
  const replies=await Promise.all([once(scene),once(scene)]);
  assert.deepEqual(replies.map(r=>r.state),["added","ignored"]);
  app.remember(product,1);
  assert.equal((await begin("cart")(scene)).qty,2);
  assert(undo() && !undo());
  assert.equal(app.lines[id],1);
  await begin("cart")(scene);
  app.applyLine(id,-1,1,null,true);
  assert(!undo());
});

test("按起购量加入，不超库存，撤销首扫，已有旧行不自动合并",async()=>{
  const {app,begin,undo}=setup(()=>found({minimum:3}));
  assert.equal((await begin("cart")(scene)).qty,3);
  assert.equal((await begin("cart")(scene)).state,"stock");
  assert(undo());
  assert.deepEqual(app.lines,{});
  app.lines[id]=1;
  assert.equal((await begin("cart")(scene)).state,"reselect");
  assert.equal(app.lines[id],1);
});

test("取消、清空购物车、下一次扫描均丢弃迟到结果",async()=>{
  const {app,begin,cancel}=setup();
  for(const action of [cancel,()=>app.clearCart(),()=>begin("cart")]){
    const delayed=begin("cart")(scene);
    action();
    assert.equal((await delayed).state,"ignored");
    assert.deepEqual(app.lines,{});
  }
});

test("非法码、停用、下架、断网、缺货和不明行均不加购",async()=>{
  for(const resolve of [()=>({state:"review"}),()=>({state:"removed"}),()=>{throw Error();},
    ()=>found({quantity:0}),()=>found({id:"bad"}),()=>null]){
    const {app,begin}=setup(resolve);
    assert.equal((await begin("cart")("KW5001")).state,"invalid");
    assert.notEqual((await begin("cart")(scene)).state,"added");
    assert.deepEqual(app.lines,{});
  }
});
