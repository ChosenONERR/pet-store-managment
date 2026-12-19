import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import crypto from "node:crypto";
import { accept, bundle, projection, privateAccess, verifyPrivateFunction, watchCycle, unconfirmedWrite } from "./shelf_private.mjs";
import { reader } from "./shelf_reader.mjs";
import { sha } from "./cloud_catalog.mjs";
import { trialFiles } from "./shelf_trial.mjs";

const appid="wx"+"c".repeat(16),env="xingban-pet-"+"b".repeat(17);
const context={APPID:appid,OPENID:"fake",ENV:env};
const cfg={appid,env,member:sha([appid,env,context.OPENID].join(":"))};
test("读取短暂中断不退出；恢复后保留失败阶段，不存异常正文",async()=>{
  const states=[];
  const save=async state=>states.push(state);
  const failed=await watchCycle({},async stage=>{
    await stage("读取候选");
    throw Error("sensitive");
  },save);
  assert.equal(failed.failed,true);
  assert.equal(failed.lastFailure.stage,"读取候选");
  const ok=await watchCycle(failed,async stage=>{await stage("核对回执",123);},save);
  assert.equal(ok.failed,false);
  assert.equal(ok.batch,123);
  assert.deepEqual(ok.lastFailure,failed.lastFailure);
  assert.equal(states.at(-1),ok);
  assert(!JSON.stringify(states).includes("sensitive"));
});
test("只有准备文件可续；云写入无回执禁止自动重放",()=>{
  assert(!unconfirmedWrite(["prepared.json","upload"]));
  for(const marker of ["upload.started","functions"]){
    assert(unconfirmedWrite([marker]));
    assert(!unconfirmedWrite([marker,"receipt.json"]));
  }
});
test("空模板、意外触发器和未拒绝访问都不能作为部署成功回执",async()=>{
  const fn={Status:"Active",Type:"Event",Handler:"index.main",Triggers:[],CodeInfo:"entry"};
  const verify=(changes,ret={denied:true})=>verifyPrivateFunction(async cmd=>
    cmd==="fn detail shelfPrivate" ? {...fn,...changes} : {InvokeResult:0,RetMsg:JSON.stringify(ret)},"entry");
  await verify({});
  await assert.rejects(verify({CodeInfo:"placeholder"}));
  await assert.rejects(verify({Triggers:[{}]}));
  await assert.rejects(verify({},{}));
  await assert.rejects(verify({},{denied:true,items:[]}));
});
test("私有存储拒绝公开、仅登录和不明确的规则",()=>{
  assert(privateAccess({acl:"ADMINONLY",aclDesc:"admin only",rule:null}));
  for(const acl of ["READONLY","PRIVATE","ADMINWRITE","UNKNOWN"])
    assert.equal(privateAccess({acl,rule:{read:false,write:false}}),false);
  assert.equal(privateAccess({acl:"ADMINONLY",rule:{read:true,write:false}}),false);
  assert.equal(privateAccess({acl:"ADMINONLY",rule:null,read:true}),false);
  assert(privateAccess({acl:"CUSTOM",rule:{read:false,write:false}}));
  assert(privateAccess({Rule:JSON.stringify({read:false,write:false})}));
  for(const rule of [{read:true,write:false},{read:false,write:true},{read:"auth != null",write:false},
    {},null,{read:false,write:false,other:true}])assert.equal(privateAccess(rule),false);
});
test("真实批次拒绝倒退和过期，指定历史日期仅限首次私测",()=>{
  const at=Date.parse("2026-12-15T02:30:00+08:00"), c={at,day:"2026-12-15"};
  const now=at+31*3600000;
  assert.throws(()=>accept(c,null,null,now));
  assert.equal(accept(c,null,c.day,now),true);
  assert.equal(accept(c,c,null,now),false);
  assert.throws(()=>accept(c,{at:at+1},c.day,now));
  assert.throws(()=>accept(c,{at:at-1},c.day,now));
});
test("私有货架：五页，限制身份，图集签名与库存隔离",async ()=>{
  const {mini,server,trial}=await bundle(cfg);
  const manifest=JSON.parse(server.get("package.json"));
  assert.equal(manifest.dependencies.sax,"1.8.1");
  assert.equal(manifest.overrides.sax,"1.8.1");
  for (const [k,data] of mini) {
    if (!["mini/source.js","mini/pages/catalog.wxml","mini/pages/home.wxml","project.config.json"].includes(k))
      assert.deepEqual(data,trial.get(k));
  }
  assert.equal(JSON.parse(mini.get("mini/app.json")).tabBar.list.length,5);
  assert(![...mini.values()].some(v=>v.includes(cfg.member)));
  const raw=await readFile(new URL("sign.webp",import.meta.url));
  const doc=JSON.parse((await trialFiles(appid,env,cfg.member)).get("functions/shelfTrial/catalog.json"));
  for(const row of doc.rows) row.thumb=(row.gallery=[sha(raw)])[0];
  const packet={doc,key:sha(JSON.stringify(doc)),image:()=>raw};
  const view=projection(packet);
  assert.throws(()=>projection({...packet,image:()=>Buffer.from("bad")}));
  assert.deepEqual(JSON.parse(view.raw).rows.map(r=>r.quantity),doc.rows.map(r=>r.quantity));
  const deps={"node:crypto":crypto,"node:fs/promises":{readFile:async()=>Buffer.from(view.raw)},
    "./private.json":{...cfg,edition:3,revision:view.revision,images:{[sha(raw)]:"c".repeat(32)},root:"cloud://test/shelf"},
    "wx-server-sdk":{init(){},getWXContext:()=>context,getTempFileURL:async ({fileList})=>({
      fileList:fileList.map(({fileID})=>({fileID,status:0,tempFileURL:"https://example.invalid/test.webp"}))})}};
  const api={};
  const runtime={environment:JSON.stringify({WX_APPID:appid,WX_OPENID:context.OPENID})};
  new Function("exports","require","__dirname","reader",server.get("index.js")
    .replace('import("./shelf_reader.mjs")','Promise.resolve({reader})'))(api,k=>deps[k],".",reader);
  for(const key of ["OPENID","APPID","ENV","FROM_APPID"]){
    const saved=context[key];
    context[key]="unauthorized";
    assert.deepEqual(await api.main({action:"list",[key]:saved},runtime),{denied:true});
    context[key]=saved;
  }
  const mod={};
  new Function("wx","module",mini.get("mini/source.js"))({cloud:{init(){},callFunction:async({name,data})=>{
    assert.equal(name,"shelfPrivate");
    return {result:await api.main(data,runtime)};
  }}},mod);
  const source=mod.exports.selectSource();
  assert.equal(source.store,false);
  assert.match(mini.get("mini/source.js"),/const requireStock = true;/);
  for (const [name,body] of mini) if (name.endsWith(".wxml")) assert.doesNotMatch(body,/\.quantity|\.lowStock|仅剩/);
  const page=await source.list({q:"kw9001"});
  const key=page.items[0].id;
  assert.equal(source.peek(key).code,"9001");
  const item=await source.detail(key);
  assert.equal(await source.detail(key),item);
  const quote=await source.quote([key]);
  assert.equal(quote.get(key).revision,item.revision);
  assert.equal(quote.get(key).discountPrice,item.discountPrice);
  assert(!quote.get(key).thumb);
  assert((await source.quote([key],true)).get(key).thumb);
  assert(item.thumb && item.gallery.length && item.stockOnly);
  for (const environment of [undefined,"{}", "{", JSON.stringify({WX_APPID:appid,WX_OPENID:"other"})]) {
    assert.deepEqual(await api.main({action:"list",...runtime},{environment}),{denied:true});
  }
  assert.equal(item.quantity,doc.rows.find(row=>row.id===item.id).quantity);
  assert(!/rank|OPENID|fingerprint/.test(JSON.stringify(item)));
});
