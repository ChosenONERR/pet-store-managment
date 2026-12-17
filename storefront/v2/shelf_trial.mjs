import { build } from "./shelf_build.mjs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { checkManifest, sha } from "./cloud_catalog.mjs";
import sample from "../miniprogram/sample.js";
import { once } from "node:events";

// Some IDE versions return only "version" to Tool.getInfo. Use the same local
// evaluation API and verify the actual SDK and active app before any cloud call.
async function connect() {
  const ws = new WebSocket("ws://127.0.0.1:17846");
  await once(ws,"open");
  let counter = 0;
  return {
    disconnect:() => ws.close(),
    evaluate(fn,...args) {
      return new Promise((resolve,reject) => {
        const id = String(++counter);
        const timer = setTimeout(()=>reject(Error("模拟器未在时限内响应")),18000);
        ws.onmessage = e => {
          const msg = JSON.parse(e.data);
          if (msg.id !== id) return;
          clearTimeout(timer);
          if (msg.error) reject(Error("微信模拟器调用失败"));
          else resolve(msg.result?.result);
        };
        ws.send(JSON.stringify({id,method:"App.callFunction",params:{functionDeclaration:fn.toString(),args}}));
      });
    }
  };
}

const root = new URL("../../outputs/xingban_shelf_cloud/",import.meta.url);
const json = data => JSON.stringify(data,null,2);
async function simulatedCatalog() {
  const rows = [];
  for (let offset = 0; offset !== null;) {
    const page = sample.list({ offset });
    for (const item of page.items) {
      const {id,name,code,spec,category,shelf,originalPrice,discountPrice,quantity} = item;
      if (!originalPrice && !discountPrice) continue;
      const key = /主粮/.test(category) ? "food" : /零食/.test(category) ? "snack" : "care";
      const thumb = sha(await readFile(new URL("../miniprogram/banners/"+key+".jpg",import.meta.url)));
      rows.push({ id,name,code,spec,category,shelf,originalPrice,discountPrice,quantity,
        paths:[category],brand:"模拟",rank:100-rows.length,group:item.variants?.[0].id || null,
        single:true,thumb,gallery:[thumb] });
    }
    offset = page.nextOffset;
  }
  assert.equal(rows.length,9);
  const tree = [...new Set(rows.map(row => row.category))].map(name => [name,[]]);
  const doc = {version:1,date:"2026-12-16",tree,rows};
  checkManifest(doc);
  return json(doc);
}
export async function trialFiles(appid,env,member) {
  assert(/^xingban-pet-[a-z0-9]{17}$/.test(env));
  const full = await build({appid,env});
  const files = new Map();
  const config = {appid,env};
  const folder = member ? "functions/shelfTrial/" : "probe/shelfTrial/";
  if (!member) {
    for (const [path,data] of full) {
      if (!path.startsWith("functions/")) files.set(path,data);
    }
    const replace = (file,from,to) => {
      const data = files.get("mini/"+file);
      assert(data.includes(from),file);
      files.set("mini/"+file,data.replace(from,to));
    };
    replace("source.js", 'name: "shelf"', 'name: "shelfTrial"');
    replace("source.js","  if (!/^[a-f0-9]",'  if (result?.denied) throw Error("内测未放行");\n  if (!/^[a-f0-9]');
    replace("pages/home.js",'"商品暂时无法更新，请稍后重试。"', '/appid missing/i.test(String(err?.errMsg || err?.message)) ? "微信未识别 AppID，请检查项目详情并重新编译。" : err?.message === "内测未放行" ? "已连接云端，等待核对内测账号。" : "云端未连接，请点击重试。"');
    replace("source.js", "if (!/^[a-f0-9]", "if (result?.simulation !== true || !/^[a-f0-9]");
    replace("source.js", "petstar:shelf:", "petstar:shelfTrial:");
    // Only the verified synthetic batch has local emoji and mock stock limits.
    const demo = JSON.parse(await simulatedCatalog());
    const display = Object.fromEntries(demo.rows.map(({id,quantity})=>[id,[sample.find(id).icon,quantity]]));
    replace("source.js","function product(p, revision) {",
      "const mockDisplay = "+JSON.stringify(display)+";\nfunction product(p, revision) {");
    replace("source.js","return { ...p, stockOnly: true, revision };",
      'if (revision !== "'+sha(json(demo))+'" || !mockDisplay[p.id]) throw Error("模拟商品版本不符");\n' +
      '  const [icon,quantity] = mockDisplay[p.id];\n  return { ...p, icon, quantity, thumb:"", gallery:[], revision };');
    // Restore the original preview labels and keep the selected department when switching tabs.
    replace("source.js","local: true, store: true","local: false, store: false");
    replace("pages/home.wxml",' wx:if="{{day}}">库存参考 · 更新于 {{day}}','>模拟商品');
    replace("pages/catalog.wxml","库存参考 · 更新于","内测");
  } else {
    assert(/^[0-9a-f]{64}$/.test(member));
    const catalog = await simulatedCatalog();
    config.revision = sha(catalog);
    config.member = member;
    files.set(folder+"catalog.json",catalog);
    for (const file of ["shelf_reader.mjs","shop_index.mjs","cloud_catalog.mjs"])
      files.set(folder+file,full.get("functions/shelf/"+file));
  }
  files.set(folder+"index.js",await readFile(new URL("shelf_trial.cjs",import.meta.url),"utf8"));
  files.set(folder+"trial.json",json(config));
  files.set(folder+"package.json",full.get("functions/shelf/package.json"));
  return files;
}

export async function save(files,folder) {
  await mkdir(new URL(folder,root));
  for (const [path,data] of files) {
    const url = new URL(path,root);
    await mkdir(new URL(".",url),{recursive:true});
    await writeFile(url,data,{flag:"wx"});
    assert((await readFile(url)).equals(Buffer.from(data)));
  }
  console.log("已核对",files.size,"个文件，尚未上传");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [mode,dir,env] = process.argv.slice(2);
  const {appid,projectname} = JSON.parse(await readFile(dir+"/project.config.json","utf8"));
  assert(projectname === "星伴宠物生活馆" && /^wx[a-f0-9]{16}$/.test(appid));
  if (mode === "--prepare") await save(await trialFiles(appid,env),"");
  else if (mode === "--verify" || mode === "--smoke") {
    const expected = JSON.parse(await readFile(new URL("probe/shelfTrial/trial.json",root)));
    assert(expected.appid === appid && expected.env === env);
    const mp = await connect();
    try {
      const project = JSON.parse(await readFile(new URL("project.config.json",root)));
      assert(project.appid === appid && project.projectname === "星伴货架内测");
      const same = await mp.evaluate((id,key) => {
        const app = wx.getAccountInfoSync().miniProgram;
        // DevTools may obscure appId. The server still requires the exact WX context.
        return !!wx.cloud && !!wx.getAppBaseInfo().SDKVersion && (app.appId === id ||
          (app.appId === "" && app.envVersion === "develop" && wx.getDeviceInfo().platform === "devtools")) &&
          getApp().source.cartKey === "petstar:shelfTrial:"+key+":v1";
      },appid,env);
      assert(same === true,"模拟器没有打开对应内测包");
      const query = data => mp.evaluate(async (env,data) => {
        try {
          const { result } = await wx.cloud.callFunction({name:"shelfTrial",config:{env},data});
          return result;
        } catch (e) { return {error:Number(e.errCode)||-1}; }
      },env,data);
      const first = await query({action:"list"});
      if (first?.error) throw Error("微信调用未成功，检查项目 AppID、开发者身份及环境关联");
      if (mode === "--verify") {
        assert(first?.denied === true && !first.items,"核对阶段禁止商品访问");
        const check = await query({action:"verify"});
        assert(/^[a-f0-9]{64}$/.test(check?.fingerprint),"未能核实本机开发者");
        await save(await trialFiles(appid,env,check.fingerprint),"functions/");
      } else {
        const doc = await readFile(new URL("functions/shelfTrial/catalog.json",root));
        assert(first?.simulation === true && first.revision === sha(doc) && first.items.length === 5);
        assert((await query({action:"verify"})).unavailable);
        const found = await mp.evaluate(async () => {
          const {source} = getApp();
          const a = (await source.list({q:"KW9001"})).items[0];
          const b = (await source.list({q:"9005"})).items[0];
          const item = await source.detail(a.id);
          return [a.shelf,b.shelf,item.variants.length,Math.round(100*(a.discountPrice+b.discountPrice))];
        });
        assert.deepEqual(found,[1,6,2,2980]);
        console.log("云端版本、权限、搜索、规格、货架和价格核实通过");
      }
    } finally { await mp.disconnect(); }
  } else throw Error("未知操作");
}
