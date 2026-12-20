import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdtemp,readFile,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {bannerStore} from "./checkout_banner_store.mjs";
import {defaults} from "./checkout_banners.mjs";
import {demo,withBanners} from "./checkout_banners_phone.mjs";
import {cameraDemo} from "./checkout_camera.mjs";
import {startDesk} from "./checkout_desk.mjs";

test("登录保存 → 独立服务重读同一目录 → 拒绝旧版本 → 损坏后保留上次可用配置",async t=>{
  const folder=await mkdtemp(join(tmpdir(),"checkout-p3-test-"));
  async function launch() {
    const {server,confirm}=startDesk(Date.now,null,bannerStore(folder));
    t.after(()=>server.close());
    await once(server,"listening");
    const origin="http://127.0.0.1:"+server.address().port;
    let cookie="";
    const post=(path,data)=>fetch(origin+"/"+path,{method:"POST",headers:{origin,cookie,"X-Desk":"1"},body:JSON.stringify(data)});
    assert.equal((await post("banners")).status,403);
    const login=await post("login");
    cookie=login.headers.get("set-cookie").split(";")[0];
    assert(confirm((await login.json()).code));
    return post;
  }
  const a=await launch(), b=await launch();
  const items=defaults().reverse();
  const jpg=await readFile(new URL("../miniprogram/banners/snack.jpg",import.meta.url));
  items[0].image="data:image/jpeg;base64,"+jpg.toString("base64");
  assert.equal((await a("banners/save",{items,version:0})).status,200);
  assert.equal((await b("banners/save",{items,version:0})).status,409);
  const c=await launch();
  const loaded=await (await c("banners")).json();
  assert.equal(loaded.version,1);
  assert(loaded.persistent && loaded.items[0].image===items[0].image);
  const files=await demo(loaded.items);
  assert(files.get("mini/banners/care.jpg").equals(jpg));
  await writeFile(join(folder,"v2.json"),"{",{flag:"wx"});
  await writeFile(join(folder,"v3.json"),'{"version":3,"items":[]}',{flag:"wx"});
  const fallback=await (await c("banners")).json();
  assert.equal(fallback.version,3);
  assert.equal(fallback.recovered,1);
  assert(fallback.items[0].image===items[0].image);
  assert.equal((await c("banners/save",{items:defaults(),version:3})).status,200);
  assert.equal(bannerStore(folder).read().version,4);
});

test("轮播按排期过滤、改序后按目标跳转，保留到店礼、地址与非首页文件",async()=>{
  const items=defaults().reverse();
  items[0].target="food";
  items[1].end="2020-01-01T00:00";
  const base=await cameraDemo();
  const files=withBanners(base,items);
  for(const [name,value] of base) if(!name.startsWith("mini/pages/home."))assert(files.get(name)===value,name);
  const html=files.get("mini/pages/home.wxml");
  assert(html.includes('bindtap="showVisitGift"') && html.includes('bindtap="copyGiftWechat"'));
  assert(html.includes('is="storeInfo"') && html.includes('data-target="{{item.target}}"'));
  let page,route,opened;
  const app={syncPage(){},searchTags(){return [];},source:{},browse(v){route=v;},overlay(v){opened=v;}};
  const wx={};
  const modules={};
  const load=name=>{
    const key=name.split("/").pop();
    if(key==="source" || key==="basket")return {};
    if(!modules[key]){
      const mod={exports:{}};
      new Function("require","module","wx","Page","getApp",files.get("mini/"+key+".js"))(load,mod,wx,p=>page=p,()=>app);
      modules[key]=mod.exports;
    }
    return modules[key];
  };
  const preview=await demo(items);
  assert(!preview.has("mini/owner.png"));
  files.set("mini/contact.js",preview.get("mini/contact.js"));
  new Function("require","getApp","wx",files.get("mini/pages/home.js"))(load,()=>app,wx);
  page.setData=function(d){Object.assign(this.data,d);};
  page.onShow();
  assert.deepEqual(page.data.slides.map(x=>x.key),["care","snack","gift"]);
  page.campaign({currentTarget:{dataset:{target:page.data.slides[0].target}}});
  assert.deepEqual(route,{q:"主粮"});
  for(const [target,q] of [["snack","零食"],["food","主粮"],["care","清洁"]]){
    page.campaign({currentTarget:{dataset:{target}}});
    assert.deepEqual(route,{q});
  }
  page.showVisitGift();
  assert(page.data.giftOpen && opened);
  page.closeVisitGift();
  assert(!opened);
  const bad=withBanners(base,[{target:"unknown"}]);
  assert.equal(bad.get("mini/pages/home.js"),withBanners(base,defaults()).get("mini/pages/home.js"));
});
