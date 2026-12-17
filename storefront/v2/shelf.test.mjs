import test from "node:test";
import assert from "node:assert/strict";
import { posix } from "node:path";
import { build } from "./shelf_build.mjs";
import { reader } from "./shelf_reader.mjs";
import { sha } from "./cloud_catalog.mjs";
import basket from "../miniprogram/basket.js";

const appid = "wx" + "0".repeat(16), env = "simulated-shelf";
const root = "cloud://simulated-shelf.bucket/shelf";
const identity = { APPID:appid, OPENID:"simulated-member" };
const id = n => "p-" + String(n).padStart(39,"0");
const rows = Array.from({length:8}, (_,i) => ({
  id:id(i), name:i < 2 ? "合成猫粮" : "样例" + i, category:"猫粮", paths:["猫粮"],
  spec:(i+1)+"kg", code:String(9000+i), shelf:[6,1,3,null,2,4,5,5][i],
  originalPrice:12, discountPrice:9.99, quantity:i === 7 ? 0 : 42, rank:10,
  group:i < 2 ? id(0) : null, single:true, brand:"样例",
  thumb:sha("t"+i), gallery:[sha("a"+i),sha("b"+i)]
}));
function fixture() {
  const bytes = Buffer.from(JSON.stringify({ version:1,date:"2026-12-15",tree:[["猫粮",[]]],rows }));
  const revision = sha(bytes);
  return { revision, root, appId:appid, readers:new Set([identity.OPENID]),
    read:async path => { assert.equal(path, root+"/catalog/"+revision+".json"); return bytes; },
    sign:async paths => paths.reverse().map(fileID => ({
      fileID, tempFileURL:"https://example.invalid/" + fileID.split("/").pop()
    })) };
}
test("内测入口只信任平台身份、指定版本和两种只读操作", async () => {
  const options = fixture(), run = reader(options);
  const event = { action:"list", ...identity };
  await assert.rejects(run(event, {}), /未开放/);
  await assert.rejects(run(event, {...identity,APPID:"other"}), /未开放/);
  await assert.rejects(run({action:"submitWish"}, identity), /不支持/);
  await assert.rejects(run({...event,offset:-1}, identity), /不支持/);
  await assert.rejects(reader({...options,read:async()=>Buffer.from("{}")})(event,identity), /版本/);
  const first = await run(event, identity);
  assert.equal(first.items.length,5);
  assert.equal(first.nextOffset,5);
  assert.equal((await run({...event,offset:5},identity)).items.length,2);
  options.readers.clear();
  await assert.rejects(run(event,identity), /未开放/);
});

test("云适配端到端模拟：按货号找规格、按货架查找、图序与库存隐私", async () => {
  const files = await build({ appid, env });
  const run = reader(fixture());
  const wx = { cloud: {
    init: o => assert.deepEqual(o,{env,traceUser:false}),
    async callFunction({name,data}) {
      assert.equal(name,"shelf");
      return { result:await run(data,identity) };
    }
  }};
  const mod = {};
  new Function("module","wx",files.get("mini/source.js"))(mod,wx);
  const source = mod.exports.selectSource({ local:"1",wishes:"1" });
  assert(!source.submitWish);
  assert.equal((await source.list({q:"KW9001"})).items[0].spec,"2kg");
  assert.equal((await source.list({q:"3号架"})).items[0].id,id(2));
  const p = await source.detail(id(0));
  assert.equal(p.variants.length,2);
  assert(p.gallery[0].endsWith(sha("a0")+".webp"));
  assert(!/quantity|rank|brand|OPENID/.test(JSON.stringify(p)));
  assert.equal(await source.detail(id(55)),null);
  assert.equal(basket.show(await source.detail(id(7))).note,"暂时缺货");
  wx.cloud.callFunction = async () => ({result:{unavailable:true}});
  await assert.rejects(source.list(),/货架版本/);
});

test("原版购物车：保留加入顺序，只复制已勾选且可计价的商品", () => {
  const qty = Object.fromEntries(rows.map(row=>[row.id,1]));
  const lookup = key => ({...rows.find(row=>row.id===key),inStock:key!==id(7)});
  const bill = basket.cart(qty,lookup,{},new Set([id(4)]));
  assert.deepEqual(bill.lines.map(row=>row.id),Object.keys(qty));
  assert.equal(bill.total,"59.94");
  const list = basket.shoppingList(bill);
  assert.match(list,/^你好，我想购买以下商品：[^]*9000[^]*9001/);
  assert.doesNotMatch(list,/号架|位置待确认/);
  assert.doesNotMatch(list,/9004|9007/);
  const offline = basket.cart({[id(0)]:1},()=>false,{[id(0)]:rows[0]});
  assert(offline.lines[0].stale);
  assert.equal(basket.shoppingList(offline),"");
});

test("原版五页独立构建：不带回环、提交、私人配置或云端清单", async () => {
  for (const cloud of [true,false]) {
    const files = await build(cloud ? {appid,env} : {});
    const config = JSON.parse(files.get("mini/app.json"));
    assert.equal(config.window.navigationStyle,"custom");
    const header = files.get("mini/contact.wxml").split("</template>")[0];
    assert.match(header, /<image class="brand-logo" src="\/brand\.png" mode="aspectFit"/);
    const logo = files.get("mini/brand.png");
    assert.equal(logo.subarray(0,8).toString("hex"), "89504e470d0a1a0a");
    assert.deepEqual([logo.readUInt32BE(16),logo.readUInt32BE(20)], [204,125]);
    assert.ok(!files.has("mini/sign.webp"));
    for (const page of config.pages) assert.match(files.get("mini/"+page+".wxml"), /is="brandHeader"/);
    assert.deepEqual(config.pages,["pages/home","pages/catalog","pages/cart","pages/wish","pages/guide"]);
    assert.deepEqual(config.tabBar.list.map(t=>t.text),["首页","全部商品","店内找货","购物车","心愿单"]);
    assert.equal(files.has("mini/sample.js"),!cloud);
    assert.equal(files.has("functions/shelf/index.js"),cloud);
    let page, app, target;
    const pages = {};
    const wx = { getStorageSync() {}, setStorageSync() {}, showToast() {},switchTab({url}) {target=url;} };
    function load(file) {
      const mod = { exports:{} };
      const require = path => load(posix.join(posix.dirname(file),path.endsWith(".js") ? path : path+".js"));
      assert(files.has(file), file);
      new Function("module","require","App","Page","wx","getApp",files.get(file))(
        mod, require, value => { app=value; }, value => { page=value; }, wx, () => app);
      return mod.exports;
    }
    load("mini/app.js");
    app.onLaunch();
    if (!cloud) {
      await app.change(id(5),1);
      await app.change(id(1),1);
    }
    for (const name of config.pages) {
      load("mini/"+name+".js");
      const markup = files.get("mini/"+name+".wxml");
      assert.doesNotMatch(markup,/bindtap="debug"|wayfinding|aisle-head/);
      if (name === "pages/home" || name === "pages/catalog") assert.match(markup,/bindtap="wish"/);
      pages[name]=page;
      page.setData = patch => Object.assign(page.data,patch);
      for (const [,method] of markup.matchAll(/(?:bind|catch)\w+="(\w+)"/g))
        assert.equal(typeof page[method],"function",method);
    }
    pages["pages/home"].wish();
    assert.equal(target,"/pages/wish");
    const catalog=pages["pages/catalog"];
    catalog.data.q="无香猫砂";
    catalog.wish();
    assert.equal(app.wanted,"无香猫砂");
    page=pages["pages/wish"];
    page.onShow();
    assert.equal(page.data.wish,"无香猫砂");
    assert.equal(page.data.connected,false);
    await page.save();
    assert.match(page.data.hint,/没有发出/);
    page=pages["pages/cart"];
    await page.onShow();
    if (!cloud) {
      assert.deepEqual(page.data.lines.map(p=>p.code),["9005","9001"]);
      assert.equal(page.data.total,"29.80");
    }
  }
});

test("分组不改变勾选或金额，未知货架最后，清单不丢组名",()=>{
  const items = [rows[3],rows[7],rows[1],rows[6]].map(row=>({...row,inStock:true,quantity:5}));
  const unchecked=new Set([id(6)]);
  const result=basket.cart(Object.fromEntries(items.map(p=>[p.id,2])),key=>items.find(p=>p.id===key),{},unchecked);
  const grouped=basket.byShelf(result.lines);
  assert.deepEqual(grouped.map(r=>r.code),["9001","9006","9007","9003"]);
  assert.deepEqual(result.lines.map(r=>r.code),["9003","9007","9001","9006"]);
  assert.equal(basket.summarize(grouped,unchecked).total,result.total);
  assert.match(basket.shoppingList({...result,grouped:true,lines:grouped}),/5号货架】\n.*9007[^]*货架待确认/);
});

test("核价只读且同版，无图请求不签名，私测按真实余量限购",async()=>{
  const options=fixture();
  const fixtureDoc=JSON.parse(await options.read(root+"/catalog/"+options.revision+".json"));
  fixtureDoc.rows.forEach((r,i)=>{r.quantity=i;});
  const data=Buffer.from(JSON.stringify(fixtureDoc));
  const run=reader({...options,levels:true,revision:sha(data),read:async()=>data,sign:()=>assert.fail("多余签名")});
  const ids=rows.map(r=>r.id);
  const response=await run({action:"quote",ids},identity);
  assert.deepEqual(response.items.map(r=>r.quantity),[0,1,2,3,4,5,6,7]);
  assert(!/rank/.test(JSON.stringify(response)));
  for(const bad of [[],[id(1),id(1)],["wrong"],Array.from({length:101},(_,i)=>id(i))])
    await assert.rejects(run({action:"quote",ids:bad},identity));
  await assert.rejects(run({action:"quote",ids},{}));
});
