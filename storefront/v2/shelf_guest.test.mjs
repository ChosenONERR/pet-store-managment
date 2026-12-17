import test from "node:test";
import assert from "node:assert/strict";
import guest from "./shelf_guest.cjs";
import {registrationPhone,verifyApplicant,confirmedUser,guestPack} from "./shelf_guest.mjs";
import {sha,checkManifest} from "./cloud_catalog.mjs";
import {trialFiles} from "./shelf_trial.mjs";
import shop from "./shelf_guest_shop.cjs";
import auth from "./shelf_caller.cjs";

test("独立登记不自动授权，拒绝店主、跨应用、过期和业务请求，重试不增行",async()=>{
  const cfg={appid:"app",env:"test",owner:sha("app:test:owner"),bucket:"cloud://local",start:100,batch:"a".repeat(32)};
  const files=new Map();
  const cloud={getWXContext:()=>({APPID:"app",OPENID:id,ENV:"test"}),
    uploadFile:async({cloudPath,fileContent})=>{
      files.set(cloudPath,JSON.parse(fileContent));
      return {fileID:cfg.bucket+"/"+cloudPath};
    }};
  let id="owner";
  const call=(action="register",time=120,app="app",batch=cfg.batch)=>guest.register(cfg,cloud,
    {action,batch,OPENID:"fake",access:"customers"},{environment:{WX_APPID:app,WX_OPENID:id}},time);
  assert.deepEqual(await call(),{owner:true});
  id="second";
  for(const result of [await call("list"),await call("submit"),await call("register",99),
    await call("register",7200100),await call("register",110,"other"),await call("register",120,"app","bad")])
    assert.deepEqual(result,{denied:true});
  assert.equal(files.size,0);
  const receipt=await call();
  assert.deepEqual(receipt,await call());
  assert.equal(files.size,1);
  assert.deepEqual([...files.values()][0],{user:sha("app:test:second"),at:120});
  const [[key,row]]=files;
  assert.equal(confirmedUser(cfg,row.user,receipt.label.toUpperCase()),row.user);
  assert.throws(()=>confirmedUser(cfg,row.user,"1234567890"));
  assert.equal(verifyApplicant(cfg,key,row,140),row.user);
  assert.throws(()=>verifyApplicant(cfg,key,row,7200100));
  assert.throws(()=>verifyApplicant(cfg,key,{...row,user:cfg.owner},140));
  assert.throws(()=>verifyApplicant(cfg,key,{...row,at:99},140));
  assert.throws(()=>verifyApplicant(cfg,key+"x",row,140));
  assert.deepEqual(Object.keys(receipt).sort(),["label","registered"]);
  const phone=registrationPhone(cfg);
  assert(![...phone.values()].join("").includes(cfg.owner));
  let page;
  new Function("wx","Page",phone.get("mini/index.js"))({cloud:{callFunction:async()=>({result:receipt})}},v=>page=v);
  page.setData=data=>Object.assign(page.data,data);
  assert(!page.data.done);
  await page.register();
  assert.equal(page.data.message,receipt.label.toUpperCase());
  assert(page.data.done);
});

test("验收独立手机包与服务端：只允许核准账号，两小时到期",async()=>{
  const appid="wx"+"a".repeat(16),env="xingban-pet-"+"b".repeat(17);
  const cfg={appid,env,member:sha("owner")};
  const member=sha([appid,env,"guest"].join(":"));
  const raw=(await trialFiles(appid,env,member)).get("functions/shelfTrial/catalog.json");
  const doc=JSON.parse(raw);
  const info={edition:3,revision:sha(raw),day:doc.date,at:1,root:"cloud://"+env+".example/shelfPrivate",
    images:Object.fromEntries([...checkManifest(doc).keys()].map(k=>[k,"b".repeat(32)]))};
  const {phone,server}=await guestPack(cfg,info,raw,member,120);
  for(const key of ["shelf_customer.cjs","shelf_wish_queue.cjs","index.js","shelf_caller.cjs","need_guard.js"])
    new Function(server.get(key));
  const src=phone.get("mini/source.js");
  assert.doesNotMatch(src,/shelfCustomer|shelfWish/);
  assert.equal(src.match(/"shelfGuest"/g).length,2);
  assert(![...phone.values()].join("").includes(member));
  const policy=JSON.parse(server.get("customer.json"));
  assert.equal(policy.bucket,"cloud://"+env+".example");
  for(const action of ["list","detail","quote","submit","status"]){
    assert(shop.route(policy,{action},120));
    assert.equal(shop.route(policy,{action},7200120),null);
  }
  assert.equal(shop.route(policy,{action:"register"},150),null);
  for(const id of ["guest","owner","other"]){
    const cloud={getWXContext:()=>({APPID:appid,OPENID:id,ENV:env})};
    assert.equal(auth.caller(policy,cloud,{environment:{WX_OPENID:id,WX_APPID:appid}}),id==="guest"?member:null);
  }
});
