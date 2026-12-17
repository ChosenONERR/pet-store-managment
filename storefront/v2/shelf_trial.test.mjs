import test from "node:test";
import assert from "node:assert/strict";
import { trialFiles } from "./shelf_trial.mjs";
import { stageShelf } from "./shelf_sync.mjs";
import { reader } from "./shelf_reader.mjs";
import { sha } from "./cloud_catalog.mjs";
import { readFile } from "node:fs/promises";
import crypto from "node:crypto";

const appid = "wx"+"b".repeat(16), env = "xingban-pet-"+"a".repeat(17);
const context = {APPID:appid,ENV:env,OPENID:"synthetic-owner"};
const member = sha([appid,env,context.OPENID].join(":"));

async function start(approved) {
  const files = await trialFiles(appid,env,approved ? member : undefined);
  const folder = approved ? "functions/shelfTrial/" : "probe/shelfTrial/";
  const deps = {
    crypto, "./trial.json":JSON.parse(files.get(folder+"trial.json")),
    "wx-server-sdk":{init() {}, getWXContext:() => context},
    fs:{readFileSync:() => Buffer.from(files.get(folder+"catalog.json"))}
  };
  const entry = files.get(folder+"index.js").replace('import("./shelf_reader.mjs")','Promise.resolve({reader})');
  const api = {};
  new Function("exports","require","__dirname","reader",entry)(api,key => deps[key],".",reader);
  return {files,call:api.main};
}

test("身份核对不含商品，伪造身份不能获取清单，核对入口在放行后关闭",async () => {
  const probe = await start(false);
  assert(![...probe.files.keys()].some(path => path.endsWith("catalog.json")));
  assert.deepEqual(await probe.call({action:"list"}),{denied:true});
  assert.deepEqual(await probe.call({action:"verify"}),{fingerprint:member});
  const live = await start(true);
  const result = await live.call({action:"list"});
  assert.equal(result.items.length,5);
  assert(result.simulation);
  assert(!/quantity|rank|OPENID|fingerprint/.test(JSON.stringify(result)));
  assert.deepEqual(await live.call({action:"verify"}),{unavailable:true});
  for (const key of ["OPENID","APPID","ENV","FROM_APPID"]) {
    const before = context[key];
    context[key] = "other";
    assert.deepEqual(await live.call({action:"list",[key]:before}),{denied:true});
    context[key] = before;
  }
  const mod = {};
  const wx = {cloud:{init(){},callFunction:async ({name,data})=>{
    assert.equal(name,"shelfTrial");
    return {result:await live.call(data)};
  }}};
  new Function("wx","module",probe.files.get("mini/source.js"))(wx,mod);
  const source = mod.exports.selectSource();
  const a = (await source.list({q:"kw9001"})).items[0];
  const b = (await source.list({q:"9005"})).items[0];
  assert.deepEqual([a.shelf,b.shelf,(await source.detail(a.id)).variants.length],[1,6,2]);
  assert.equal(Math.round(100*(a.discountPrice+b.discountPrice)),2980);
  assert.equal((await source.list({q:"9007"})).items.length,0);
  assert.equal(a.quantity,6);
  assert(a.icon && !a.thumb);
  assert.equal(b.quantity,4);
  assert.equal(source.store,false);
});

test("展示同步：先校图、去重、清单最后写、重复不写，拒绝坏图和审计版本",async () => {
  const {files} = await start(true);
  const doc = JSON.parse(files.get("functions/shelfTrial/catalog.json"));
  const bytes = await readFile(new URL("sign.webp",import.meta.url));
  for (const row of doc.rows) row.thumb = (row.gallery=[sha(bytes)])[0];
  const packet = {doc,key:sha(JSON.stringify(doc)),image:()=>bytes};
  const saved = new Map();
  const storage = { read:async key=>saved.get(key)??null,
    create:async (key,data)=>{assert(!saved.has(key));saved.set(key,data);} };
  await assert.rejects(stageShelf({...packet,image:()=>Buffer.from("bad")},storage));
  assert.equal(saved.size,0);
  assert.equal((await stageShelf(packet,storage)).uploaded,2);
  assert.match([...saved.keys()][1],/^shelf\/catalog/);
  assert.equal((await stageShelf(packet,storage)).uploaded,0);
  saved.set([...saved.keys()][0],Buffer.from("bad"));
  await assert.rejects(stageShelf(packet,storage),/回读/);
  doc.version = "private-audit";
  await assert.rejects(stageShelf({...packet,key:sha(JSON.stringify(doc))},storage),/清单/);
});
