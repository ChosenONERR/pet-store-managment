// Offline only. Export a candidate from a verified revision.
import { readFile, writeFile, mkdir, readdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { build } from "./shelf_build.mjs";
import {installPrivacy} from "./checkout_p5_privacy.mjs";
import { settings, catalogPackage } from "./shelf_private.mjs";
import { sha, digest, checkManifest } from "./cloud_catalog.mjs";

const read = name => readFile(new URL(name,import.meta.url),"utf8");
const out = fileURLToPath(new URL("../../outputs/",import.meta.url));
export async function customerPhone(cfg,mode="members") {
  assert(["members","customers"].includes(mode));
  const files = await build(cfg);
  const phone = new Map([...files].filter(([name])=>name.startsWith("mini/")));
  const project = JSON.parse(files.get("project.config.json"));
  delete project.cloudfunctionRoot;
  project.projectname = "星伴宠物生活馆";
  phone.set("project.config.json",JSON.stringify(project));
  for (const ext of ["js","wxml"]) {
    const name = "pages/wish."+ext;
    phone.set("mini/"+name,await read("../miniprogram/"+name));
  }
  const change = (file,from,to)=>{
    const key = "mini/"+file, before = phone.get(key);
    const after = before.replace(from,to);
    assert.notEqual(before,after,file);
    phone.set(key,after);
  };
  change("pages/cart.wxml", /{{local\?'内测商品'.*?选购结算/, "暂不支持在线支付和配送，请到店选购，联系店主结算。");
  change("pages/cart.js", /this\.data\.local \? data : "【模拟商品】\\n" \+ data/, "data");
  change("pages/home.wxml", /^.*库存参考 · 更新于.*$/m, "");
  change("pages/catalog.wxml", /^.*库存参考 · 更新于.*$/gm, "");
  change("pages/cart.wxml", '    <view class="cart-tools">',
    '    <view wx:if="{{stockTime}}" class="stock-time">库存参考 · 更新于 {{stockTime}}</view>\n    <view class="cart-tools">');
  // Carry the timestamp with this exact quote (including a cart of delisted items).
  change("source.js","return new Map(ids.map","const quote = new Map(ids.map");
  change("source.js",/    \}\)\);\r?\n  \},\r?\n  local:/, "    }));\n    quote.stockTime = timeLabel(result);\n    return quote;\n  },\n  local:");
  change("pages/cart.js","this.setData({ ...patch, grouped,",
    'this.setData({ ...patch, stockTime: this.details.size ? this.details.stockTime || "" : "", grouped,');
  change("pages/catalog.js","预览未配置联系方式","请到店咨询店主");
  change("pages/wish.js","当前为只读预览，留言还没有发出。","暂时无法提交，请稍后再试。");
  change("pages/wish.wxml","　{{connected?'':'只读预览，暂不能发送'}}","");
  change("source.js",'name: "shelf"','name: "shelfCustomer"');
  change("source.js","petstar:shelf:","petstar:shelfCustomer:");
  change("source.js","const requireStock = false;","const requireStock = true;");
  change("source.js","store: true","store: false");
  phone.set("mini/source.js",phone.get("mini/source.js")+"\n"+await read("shelf_customer_wish.js"));
  if (mode==="customers") {
    change("source.js","if (result.queued === false",`if (data.action==="submit" && ["minute","day"].includes(result.limited)) return result;
  if (result.queued === false`);
    change("pages/wish.js","if (result.rejected === true)",`if (result.limited) {
        notice("心愿暂未提交", result.limited==="day" ?
          "今天的提交次数已用完，内容已保留。请明天再试，或直接联系店主。" :
          "提交有点频繁，内容已保留。请稍等一分钟再试。", true);
        return;
      }
      if (result.rejected === true)`);
  }
  installPrivacy(phone);
  for (const [name,data] of phone) {
    if (name.endsWith(".js")) new Function(data);
    if (typeof data==="string") assert.doesNotMatch(data,/内测|预览|模拟商品|调试|vConsole|setEnableDebug|shelfPrivate|shelfWishTrial|127\.0\.0\.1/i,name);
  }
  return phone;
}

export async function functionsFor(cfg,info,raw,access) {
  const {appid,env} = cfg;
  assert(/^wx[a-f0-9]{16}$/.test(appid) && /^xingban-pet-[a-z0-9]{17}$/.test(env));
  assert(info.edition===3 && sha(raw)===info.revision && Number.isSafeInteger(info.at));
  const doc = JSON.parse(raw);
  assert.equal(doc.date,info.day);
  const images = {};
  for (const key of checkManifest(doc).keys()) {
    assert(/^[a-f0-9]{32}$/.test(info.images[key]));
    images[key]=info.images[key];
  }
  assert(info.root.startsWith("cloud://"+env+".") && /^cloud:\/\/[a-z0-9.-]+\/shelfPrivate$/.test(info.root));
  const shared = {appid,env,access:access.mode};
  if (access.mode==="members") {
    assert(access.members.length && access.members.every(digest));
    shared.members=access.members;
  } else assert.equal(access.mode,"customers");
  const files = new Map();
  for (const name of ["shelfCustomer","shelfWish"]) {
    const base = "functions/"+name+"/";
    files.set(base+"shelf_caller.cjs",await read("shelf_caller.cjs"));
    files.set(base+"package.json",JSON.stringify({name:name.toLowerCase(),private:true,main:"index.js",dependencies:{"wx-server-sdk":"3.0.1"}}));
    if (name==="shelfWish") {
      files.set(base+"customer.json",JSON.stringify({...shared,bucket:info.root.split("/shelfPrivate")[0]}));
      files.set(base+"need_guard.js",await read("../miniprogram/need_guard.js"));
      files.set(base+"index.js",(await read("shelf_wish_queue.cjs")).replace("../miniprogram/need_guard.js","./need_guard.js"));
      if(access.mode==="customers") {
        files.set(base+"shelf_wish_queue.cjs",files.get(base+"index.js"));
        files.set(base+"package.json",JSON.stringify({name:"shelfwish",private:true,main:"index.js",
          dependencies:{"wx-server-sdk":"3.0.1","cos-nodejs-sdk-v5":"2.15.4"}}));
        files.set(base+"index.js",await customerWishEntry());
      }
    } else {
      files.set(base+"package.json",catalogPackage(JSON.parse(files.get(base+"package.json"))));
      files.set(base+"customer.json",JSON.stringify({...shared,images,revision:info.revision,root:info.root,updatedAt:info.at}));
      files.set(base+"catalog.json",raw);
      files.set(base+"index.js",(access.mode==="customers"?"// Customer catalog: ":"// Member catalog: ")+sha(JSON.stringify([info.at,info.revision,images,shared]))+"\n"+await read("shelf_customer.cjs"));
      for (const lib of ["cloud_catalog.mjs","shelf_reader.mjs","shop_index.mjs"]) files.set(base+lib,await read(lib));
    }
  }
  return files;
}

export async function currentBatch(cfg) {
  const base = join(out,"xingban_shelf_private","batches");
  const history = [];
  for (const directory of await readdir(base)) {
    if (!/^\d{13}-[a-f0-9]{32}$/.test(directory)) continue;
    const dir = join(base,directory);
    if (!(await readdir(dir)).includes("receipt.json")) continue;
    const info = JSON.parse(await readFile(join(dir,"receipt.json")));
    if (info.edition===3) history.push({dir,info});
  }
  const {dir,info} = history.sort((a,b)=>b.info.at-a.info.at)[0];
  const prev = JSON.parse(await readFile(join(dir,"functions/shelfPrivate/private.json")));
  assert(prev.appid===cfg.appid && prev.env===cfg.env && prev.member===cfg.member &&
    prev.revision===info.revision && prev.root===info.root && prev.updatedAt===info.at);
  assert.deepEqual(prev.images,info.images);
  assert(info.at<=Date.now() && Date.now()-info.at<30*3600000,"需要新批次");
  return {info,raw:await readFile(join(dir,"catalog.json"),"utf8")};
}

export async function customerWishEntry() {
  const dependencies=await Promise.all(["shelf_caller.cjs","shelf_wish_queue.cjs","../miniprogram/need_guard.js"].map(read));
  return "// Customer quota: "+sha(JSON.stringify(dependencies.map(s=>s.replaceAll("\r\n","\n"))))+"\n"+await read("shelf_limit.cjs");
}

export async function prepare(catalogOnly=false,mode="members") {
  const cfg = await settings();
  const {info,raw} = await currentBatch(cfg);
  const phone = catalogOnly ? new Map() : await customerPhone(cfg,mode);
  if (!catalogOnly) for (const name of ["owner.js","owner.png"]) {
    const data = await readFile(join(out,"xingban_shelf_private","mini",name));
    assert(data.length>25 && data.equals(await readFile(join("D:/pet_store/website/outputs/xingban_demo_contact_20261215",name))));
    phone.set("mini/"+name,data);
  }
  const server = await functionsFor(cfg,info,raw,mode==="members"?{mode,members:[cfg.member]}:{mode});
  if (catalogOnly) for (const name of server.keys()) if (name.startsWith("functions/shelfWish/")) server.delete(name);
  server.set("project.config.json",JSON.stringify({appid:cfg.appid,compileType:"miniprogram",cloudfunctionRoot:"functions/"}));
  const dir = join(out,"xingban_shelf_candidate",Date.now()+"-"+randomUUID());
  for (const [group,files] of [["phone",phone],["server",server]]) {
    for (const [name,data] of files) {
      const path = join(dir,group,name);
      await mkdir(dirname(path),{recursive:true});
      await writeFile(path,data,{flag:"wx",mode:0o600});
      assert((await readFile(path)).equals(Buffer.from(data)));
    }
  }
  return {dir,info,server};
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  assert(process.argv.length===3 && process.argv[2]==="--prepare");
  prepare().then(({info,dir})=>console.log("仅本机候选 / 限指定成员",info.day,info.cards,dir))
    .catch(()=>{ console.error("构建未通过"); process.exitCode=1; });
}
