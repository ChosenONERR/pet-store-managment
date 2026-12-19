import test from "node:test";
import assert from "node:assert/strict";
import {customerPhone,functionsFor} from "./shelf_customer.mjs";
import {catalogue} from "./shelf_customer.cjs";
import {reader} from "./shelf_reader.mjs";
import {trialFiles} from "./shelf_trial.mjs";
import {sha,checkManifest} from "./cloud_catalog.mjs";
import queue from "./shelf_wish_queue.cjs";
import {drain,health,prepareShell} from "./shelf_wish_queue.mjs";
import {needsSync,catalogHealth} from "./shelf_customer_sync.mjs";
import {restrictedRoutes} from "./shelf_review.mjs";
import basket from "../miniprogram/basket.js";

test("商城跟进：旧回执尚未过期也要发现停机，不能把本机成功当顾客端成功",async()=>{
  const log=[];
  const send=async text=>log.push(text);
  const now=1000000;
  const snapshot={local:99,active:88,watch:{at:now},cards:669};
  let state=await catalogHealth({},snapshot,now,send);
  assert(state.pending && !state.alerted);
  state=await catalogHealth(state,{...snapshot,watch:{at:now+300000}},now+300000,send);
  assert(state.alerted);
  assert.match(log[0],/未跟上/);
  state=await catalogHealth(state,snapshot,now+360000,send);
  assert.equal(log.length,1);
  state=await catalogHealth(state,{...snapshot,active:99},now+360000,send);
  assert.equal(log.length,1);
  state=await catalogHealth(state,{...snapshot,active:99,watch:{at:now+360000}},now+360000,send);
  assert.match(log[1],/恢复.*669/);
  assert(!state.alerted && !state.failed && !state.pending);
});
test("商品巡检：心跳过期即使批次未变也要通知；飞书未确认时沿用同一通知编号",async()=>{
  const keys=[];
  const snapshot={local:99,active:99,watch:{at:5}};
  const state=await catalogHealth({},snapshot,400000,async (text,key)=>{keys.push(key);throw Error();});
  assert(state.noticeFailed && !state.alerted);
  const next=await catalogHealth(state,snapshot,460000,async(text,key)=>{
    assert.match(text,/心跳/);
    keys.push(key);
  });
  assert(next.alerted && !next.noticeFailed);
  assert.equal(keys.length,2);
  assert.equal(keys[0],keys[1]);
});

test("只跟随更新的批次；已处理批次、倒退和同时间不同价格清单不重发",()=>{
  const prev={at:10,revision:sha("v1")};
  assert.equal(needsSync(prev,{...prev}),false);
  assert.equal(needsSync(prev,{at:11,revision:sha("v2")}),true);
  assert.throws(()=>needsSync(prev,{...prev,at:9}));
  assert.throws(()=>needsSync(prev,{...prev,revision:sha("another")}));
});

const appid="wx"+"a".repeat(16),env="xingban-pet-"+"b".repeat(17);
const cfg={appid,env,bucket:"cloud://"+env+".example",access:"customers"};
test("提审预检：两条入口独立核对，不能把受限心愿或未知配置当作对客通过",()=>{
  const owner={appid,env,member:sha("owner")};
  const locked={appid,env,access:"members",members:[owner.member]};
  const routes={shelfCustomer:locked,shelfWish:locked};
  assert.deepEqual(restrictedRoutes(owner,routes),["shelfCustomer","shelfWish"]);
  routes.shelfCustomer=cfg;
  assert.deepEqual(restrictedRoutes(owner,routes),["shelfWish"]);
  routes.shelfWish=cfg;
  assert.deepEqual(restrictedRoutes(owner,routes),[]);
  for(const invalid of [undefined,{...cfg,env:"other"},{...cfg,access:"unknown"},
    {...cfg,members:[]},{...locked,members:[sha("guest")]}])
    assert.throws(()=>restrictedRoutes(owner,{...routes,shelfWish:invalid}));
});
const user=id=>({environment:{WX_APPID:appid,WX_OPENID:id}});
const fakeCloud=id=>({
  getWXContext:()=>({APPID:appid,OPENID:id,ENV:env}),
  getTempFileURL:async({fileList})=>({fileList:fileList.map(({fileID})=>
    ({status:0,fileID,tempFileURL:"https://example.invalid/image"}))})
});

test("候选包沿用五页、库存时间和加购限制，剔除调试、内测和经营配置",async()=>{
  const phone=await customerPhone(cfg);
  const all=[...phone.values()].filter(x=>typeof x==="string").join("\n");
  assert.doesNotMatch(all,/内测|预览|模拟商品|调试|vConsole|shelfPrivate|\bmembers?\b|open_id|shelfWishes\/|customer\.json/i);
  assert.equal(JSON.parse(phone.get("mini/app.json")).pages.length,5);
  assert(!phone.has("mini/owner.png"));
  assert.match(phone.get("mini/pages/cart.wxml"),/暂不支持在线支付和配送，请到店选购，联系店主结算。/);
  for(const name of ["home","catalog","guide","wish"])assert.doesNotMatch(phone.get("mini/pages/"+name+".wxml"),/库存参考|更新于/);
  assert.match(phone.get("mini/pages/cart.wxml"),/库存参考 · 更新于 {{stockTime}}<\/view>\s*<view class="cart-tools">/);
  const mod={};
  const id="p-"+"1".repeat(39);
  const wx={cloud:{init(){},callFunction:async()=>({result:{revision:"1".repeat(64),batch:"2026-12-17",
    updatedAt:Date.parse("2026-12-17T02:30:00+08:00"),items:[null]}})}};
  new Function("module","wx",phone.get("mini/source.js"))(mod,wx);
  const quote=await mod.exports.selectSource().quote([id]);
  assert.equal(quote.stockTime,"2026-12-17 02:30");
  assert.equal(quote.get(id),null);
  const app={lines:{[id]:1},source:mod.exports.selectSource(),snapshots:{},unchecked:new Set(),
    select(){},syncPage(){},saveDisplay(){}};
  let cart;
  new Function("require","Page","getApp",phone.get("mini/pages/cart.js"))(
    name=>name==="../basket"?basket:{},page=>cart=page,()=>app);
  cart.setData=patch=>Object.assign(cart.data,patch);
  await cart.onShow();
  assert.equal(cart.data.stockTime,"2026-12-17 02:30");
  cart.group();
  assert.equal(cart.data.stockTime,"2026-12-17 02:30");
  wx.cloud.callFunction=async()=>{throw Error("offline")};
  await cart.reload();
  assert.equal(cart.data.stockTime,"");
  assert.match(phone.get("mini/source.js"),/const requireStock = true/);
  assert.match(phone.get("mini/pages/wish.js"),/能进些无香、好铲的豆腐猫砂吗/);
});

test("同一热实例连续服务两位顾客；切换身份、伪造白名单、跨应用和写操作均拒绝",async()=>{
  const member=sha([appid,env,"first"].join(":"));
  const raw=(await trialFiles(appid,env,member)).get("functions/shelfTrial/catalog.json");
  const doc=JSON.parse(raw);
  const info={edition:3,revision:sha(raw),day:doc.date,at:Date.now(),root:cfg.bucket+"/shelfPrivate",
    images:Object.fromEntries([...checkManifest(doc).keys()].map(k=>[k,"b".repeat(32)]))};
  const files=await functionsFor(cfg,info,raw,{mode:"customers"});
  const manifest=JSON.parse(files.get("functions/shelfCustomer/package.json"));
  assert.equal(manifest.dependencies.sax,"1.8.1");
  assert.equal(manifest.overrides.sax,"1.8.1");
  const config=JSON.parse(files.get("functions/shelfCustomer/customer.json"));
  assert(!files.has("functions/shelfWish/catalog.json"));
  assert(!files.get("functions/shelfWish/index.js").includes("../miniprogram"));
  let current="first";
  const cloud={...fakeCloud(current),getWXContext:()=>fakeCloud(current).getWXContext()};
  const run=catalogue(config,cloud,reader,async()=>Buffer.from(raw));
  const limited=catalogue({...config,access:"members",members:[member]},cloud,reader,async()=>Buffer.from(raw));
  const event={action:"list"};
  const item=(await limited(event,user(current))).items[0];
  for(const id of ["first","second"]) {
    current=id;
    const list=await run(event,user(id));
    assert.equal(list.items[0].id,item.id);
    const detail=await run({action:"detail",id:item.id},user(id));
    const quote=await run({action:"quote",ids:[item.id]},user(id));
    assert.equal(detail.item.quantity,quote.items[0].quantity);
    assert.equal(detail.item.discountPrice,quote.items[0].discountPrice);
    assert.doesNotMatch(JSON.stringify([list,detail,quote]),/"(member|nonce|cost|rank|profit|OPENID|token|supplier)"/i);
  }
  assert.deepEqual(await limited({...event,access:"customers",member},user(current)),{denied:true});
  for(const ctx of [{},user("first"),{environment:{WX_OPENID:current,WX_APPID:"other"}}])
    assert.deepEqual(await run(event,ctx),{denied:true});
  assert.deepEqual(await run({action:"update"},user(current)),{denied:true});
  await assert.rejects(functionsFor(cfg,info,raw+" ",{mode:"customers"}));
});

test("两人同文、重复提交、关机积压、回执中断、重启补送及越权查询",async()=>{
  const storage=new Map(), confirmed=new Set();
  const cloud=name=>({...fakeCloud(name),
    async uploadFile({cloudPath,fileContent}) {
      storage.set(cloudPath,JSON.parse(fileContent));
      return {fileID:cfg.bucket+"/"+cloudPath};
    },
    async downloadFile({fileID}) {
      const row=storage.get(fileID.slice(cfg.bucket.length+1));
      if (!row) throw Error("not ready");
      return {fileContent:Buffer.from(JSON.stringify(row))};
    }
  });
  const entry={id:"wish-"+"1".repeat(32),text:"有无香猫砂吗？"};
  const call=(name,event)=>queue.accept(cfg,cloud(name),event,user(name));
  const mock={cloud:{init(){},async callFunction({name,data}){
    assert.equal(name,"shelfWish");
    return {result:await call("a",data)};
  }}};
  const mod={};
  new Function("module","wx","setTimeout",(await customerPhone(cfg)).get("mini/source.js"))(mod,mock,fn=>fn());
  const shop=mod.exports.selectSource();
  const first=await shop.submitWish(entry);
  assert.deepEqual(await shop.submitWish(entry),first);
  assert.equal(storage.size,1);
  const submitted={action:"submit",...entry};
  const status={action:"status",id:entry.id,receipt:first.receipt};
  const second=await call("b",submitted);
  assert(second.queued && first.queued);
  assert.equal(storage.size,2);
  for(const row of storage.values())assert.deepEqual(Object.keys(row).sort(),["at","id","nonce","text"]);
  for(const event of [{...submitted,text:"a@example.invalid"},{...submitted,action:"list"},{...submitted,action:"confirm"}])
    assert.deepEqual(await call("b",event),{denied:true});
  const list=async folder=>[...storage.keys()].filter(k=>k.startsWith(queue.prefix+folder+"/")).map(key=>({key,size:120}));
  let fail=true;
  const services={list,download:async file=>storage.get(file.key),
    deliver:async row=>{confirmed.add(row.id);return true;},
    confirm:async id=>{
      if(fail){fail=false;throw Error("offline");}
      storage.set(queue.prefix+"confirmed/"+id+".json",{id,status:"confirmed"});
    }};
  assert.deepEqual(await drain(services),{sent:1,failed:1});
  assert((await call("a",status)).queued);
  assert((await call("b",status)).notified);
  assert.deepEqual(await drain(services),{sent:1,failed:0});
  assert.deepEqual(await drain(services),{sent:0,failed:0});
  assert.equal(confirmed.size,2);
  assert((await call("third",status)).queued);
  let update;
  await shop.watchWish(first,row=>update=row);
  assert.deepEqual(update,{id:entry.id,queued:false,saved:true,notified:true});
  await shop.submitWish({...entry,id:"wish-"+"2".repeat(32)});
  assert.equal((await list("incoming")).length,3);
  const last=(await list("incoming")).at(-1);
  storage.get(last.key).text="已被篡改";
  assert.deepEqual(await drain(services),{sent:0,failed:1});
  assert.equal(confirmed.size,2);
});

test("登录任务缺少 pwsh：跳过不可用版本，重复检查不累加路径，缺失时明确告警",async()=>{
  const env={ProgramFiles:"C:/Program Files",USERPROFILE:"C:/Users/owner",Path:"D:/nodejs"};
  const run=file=>({status:0,stdout:file.includes(".cache")?"PowerShell 7.5":"PowerShell 6.2"});
  prepareShell(env,run);
  prepareShell(env,run);
  const dirs=env.Path.split(";");
  assert.equal(dirs.length,2);
  assert.match(dirs[0],/owner.*\.cache.*powershell$/);
  assert.equal(dirs[1],"D:/nodejs");
  assert.throws(()=>prepareShell(env,()=>({status:null})),/wish_runtime_missing/);
  const messages=[];
  await health({},{failed:1,runtimeMissing:true},1,async msg=>messages.push(msg));
  assert.match(messages[0],/PowerShell 7/);
});

test("单次云检查超时不发异常和恢复，连续异常留阶段，真实转交失败仍立即报",async()=>{
  const messages=[];
  const notify=async msg=>messages.push(msg);
  const failure={failed:1,unavailable:true,stage:"收件列表"};
  const first=await health({},failure,1,notify);
  const ok=await health(first,{failed:0},2,notify);
  assert.deepEqual(messages,[]);
  assert.equal(ok.lastCheckFailure.stage,"收件列表");
  const repeated=await health(first,failure,3,notify);
  assert.match(messages[0],/收件列表/);
  await health(repeated,{failed:1},4,notify);
  assert.match(messages[1],/未确认转交/);
  await health(first,{failed:1},5,notify);
  assert.equal(messages.length,3);
});

test("异常提醒去重、失败再试、恢复后通知",async()=>{
  const messages=[];
  const notify=async msg=>messages.push(msg);
  let s=await health({},{failed:1},1,async()=>{throw Error("offline")});
  assert(s.noticeFailed);
  s=await health(s,{failed:1},2,notify);
  s=await health(s,{failed:1},3,notify);
  assert.equal(messages.length,1);
  s=await health(s,{failed:0},4,notify);
  assert.equal(messages.length,2);
  assert(!s.alerted);
});
