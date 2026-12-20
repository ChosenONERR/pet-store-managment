import {settings,tcb} from "./shelf_private.mjs";
import {cameraDemo} from "./checkout_camera.mjs";
import {withIdentity,checkIdentity} from "./checkout_identity.mjs";
import {checkedHistory} from "./checkout_baseline.mjs";
import {openPilot} from "./checkout_labels.mjs";
import {printRows} from "./checkout_print.mjs";
import {createHash} from "node:crypto";
import {mkdir,writeFile,readFile} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import {resolve,dirname} from "node:path";
import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";
const [mode,path]=process.argv.slice(2);
assert(/^outputs\/checkout_p2_live\d+$/.test(path));
const dir=resolve(path),server=dir+"/server",fn=server+"/functions/checkoutP2Trial";
const save=async(file,data)=>{
  await mkdir(dirname(file),{recursive:true});
  await writeFile(file,data,{flag:"wx"});
};
const wx=args=>execFileSync("cmd.exe",["/d","/c","D:\\Tencent\\微信web开发者工具\\cli.bat "+args],{windowsHide:true,stdio:"pipe",timeout:150000});
let stage="settings";
async function phoneSource(env,start,revision){
  assert(/^[a-f0-9]{64}$/.test(revision)&&Number.isSafeInteger(start));
  return (await readFile(new URL("checkout_p2_source.js",import.meta.url),"utf8"))
    .replace("P2_ENV",env).replace("P2_BATCH",String(start))
    .replace("P2_REVISION",revision).replace("P2_UNTIL",String(start+7200000));
}
async function run(){
  const cfg=await settings();
  const {appid,env,member:owner}=cfg;
  if(mode==="renew24"){
    assert(path==="outputs/checkout_p2_live02"&&/^[a-f0-9]{64}$/.test(owner)&&/^[a-z0-9-]+$/.test(env)&&!/[\s&%|]/.test(dir));
    stage="check previous deployment";
    const old=resolve("outputs/checkout_p2_live01"),base=old+"/server/functions/checkoutP2Trial";
    const prior=JSON.parse(await readFile(base+"/policy.json"));
    assert(prior.owner===owner&&prior.appid===appid&&prior.env===env&&prior.rows.length===12&&Date.now()>prior.start+7200000);
    const deployed=await tcb(cfg,"fn detail checkoutP2Trial");
    assert(deployed.Status==="Active"&&deployed.Type==="Event"&&deployed.Handler==="index.main"&&deployed.Triggers?.length===0);
    assert(deployed.CodeInfo.replaceAll("\r","").trim()===(await readFile(base+"/index.js","utf8")).replaceAll("\r","").trim());
    const start=Date.now(),duration=86400000;
    const files=await cameraDemo();
    const source=await readFile(old+"/cover/phone/mini/source.js","utf8");
    assert(source.includes(String(prior.start+7200000)));
    for(const key of files.keys()){
      if(key==="mini/owner.js"||key==="mini/owner.png")continue;
      const bytes=key==="mini/source.js"?source.replace(String(prior.start+7200000),String(start+duration))
        .replace("petstar:p2:"+prior.start,"petstar:p2:"+start):await readFile(old+"/cover/phone/"+key);
      files.set(key,bytes);
    }
    const renewed=await withIdentity(files);
    await mkdir(dir);
    for(const [key,data] of renewed)await save(dir+"/phone/"+key,data);
    await save(server+"/project.config.json",JSON.stringify({appid,compileType:"miniprogram",cloudfunctionRoot:"functions/"}));
    await save(fn+"/package.json",await readFile(base+"/package.json"));
    await save(fn+"/shelf_caller.cjs",await readFile(new URL("shelf_caller.cjs",import.meta.url)));
    await save(fn+"/index.js",await readFile(new URL("checkout_p2_live.cjs",import.meta.url)));
    await save(fn+"/policy.json",JSON.stringify({...prior,start,duration}));
    stage="renew";
    wx("cloud functions deploy --env "+env+" --project "+server+" --paths "+fn+" --remote-npm-install");
  }
  assert(/^[a-f0-9]{64}$/.test(owner)&&/^[a-z0-9-]+$/.test(env)&&!/[\s&%|]/.test(dir));
  if(mode==="deploy"){
    const l=await tcb(cfg,"fn list");
    assert(l.TotalCount===l.Functions.length&&!l.Functions.some(f=>f.FunctionName==="checkoutP2Trial"));
    const {history}=await checkedHistory();
    const load=async name=>JSON.parse(await readFile("outputs/checkout_p2_pilot01/"+name+".json"));
    const pilot=openPilot(await load("trial"),history);
    const rows=printRows(pilot,await load("captions")).map(r=>{
      assert(r.scene);
      const {id,code,spec,quantity,shelf,inStock,originalPrice,discountPrice,minimum,stripsPerBox}=pilot.resolve(r.scene).product;
      return {scene:r.scene,product:{id,code,spec,quantity,shelf,inStock,originalPrice,discountPrice,minimum,stripsPerBox,
        name:r.title,category:shelf+"号架",gallery:[],variants:[]}};
    });
    assert.equal(rows.length,12);
    const files=await withIdentity(await cameraDemo());
    const project=JSON.parse(files.get("project.config.json"));
    files.set("project.config.json",JSON.stringify({...project,appid,projectname:"宠速星 P2 店主验收"}));
    files.set("mini/source.js",await phoneSource(env,Date.now(),history.at(-1).info.revision));
    files.set("mini/checkout_lookup.js",'module.exports=require("./source").lookup;');
    files.set("mini/pages/home.wxml",files.get("mini/pages/home.wxml").replace("模拟货架 · 非店内实价","店主验收 · 五六架快照 · 不收款"));
    for(const [k,v] of files)if(k.endsWith(".js"))new Function(v);
    await mkdir(dir);
    for(const [key,data] of files)await save(dir+"/phone/"+key,data);
    await save(server+"/project.config.json",JSON.stringify({appid,compileType:"miniprogram",cloudfunctionRoot:"functions/"}));
    await save(fn+"/package.json",JSON.stringify({name:"checkoutp2trial",private:true,main:"index.js",dependencies:{"wx-server-sdk":"3.0.1"}}));
    for(const file of ["checkout_p2_live.cjs","shelf_caller.cjs"])
      await save(fn+"/"+(file==="checkout_p2_live.cjs"?"index.js":file),await readFile(new URL(file,import.meta.url)));
    const policy={appid,env,owner,rows,start:Date.now()};
    await save(fn+"/policy.json",JSON.stringify(policy));
    stage="deploy";
    wx("cloud functions deploy --env "+env+" --project "+server+" --paths "+fn+" --remote-npm-install");
  }
  const p=JSON.parse(await readFile(fn+"/policy.json"));
  const until=p.start+(p.duration===86400000?86400000:7200000);
  assert(p.owner===owner&&p.env===env&&p.appid===appid&&Date.now()<until);
  stage="verify";
  let f=await tcb(cfg,"fn detail checkoutP2Trial");
  if(mode==="template"&&f.Status==="Active"&&f.Type==="Event"&&f.Triggers?.length===0&&
    createHash("sha256").update(f.CodeInfo.replaceAll("\r\n","\n").trim()).digest("hex")==="8ffe4af1afe0de2c4f7088cb444fdfd80363ea22f31a5a5f1dd5e9cb47e20cca"){

    console.log("template verified");
    wx("cloud functions deploy --env "+env+" --project "+server+" --paths "+fn+" --remote-npm-install");
    f=await tcb(cfg,"fn detail checkoutP2Trial");
  }
  assert(f.Status==="Active"&&f.Type==="Event"&&f.Handler==="index.main"&&f.Triggers?.length===0);
  assert(f.CodeInfo.replaceAll("\r","").trim()===(await readFile(new URL("checkout_p2_live.cjs",import.meta.url),"utf8")).replaceAll("\r","").trim());
  stage="deny";
  const r=await tcb(cfg,"fn invoke checkoutP2Trial");
  const reply=typeof r.RetMsg==="string"?JSON.parse(r.RetMsg):r.RetMsg;
  if(reply?.unavailable)console.log(reply.step,reply.missing,reply.kind,reply.issue,reply.dep);
  assert(r.InvokeResult===0&&!r.ErrMsg&&(typeof r.RetMsg==="string"?JSON.parse(r.RetMsg):r.RetMsg)?.denied);
  let phone=dir+"/phone",qr=dir+"/preview.png";
  if(["refresh","sheet","cover"].includes(mode)){
    const dest=dir+"/"+(mode==="refresh"?"rescan":mode);
    const files=await withIdentity(await cameraDemo());
    const {history}=await checkedHistory();
    const snapshot=history.filter(h=>h.info.at<=p.start).at(-1);
    assert(snapshot&&p.rows.length===12);
    const rows=JSON.parse(snapshot.raw).rows;
    assert(p.rows.every(({product:t})=>rows.some(r=>r.id===t.id&&r.spec===t.spec&&r.code===t.code)));
    files.set("mini/source.js",await phoneSource(env,p.start,snapshot.info.revision));
    for(const key of ["project.config.json","mini/checkout_lookup.js"])
      files.set(key,await readFile(dir+"/phone/"+key));
    files.set("mini/pages/home.wxml",files.get("mini/pages/home.wxml").replace("模拟货架 · 非店内实价","店主验收 · 五六架快照 · 不收款"));
    new Function(files.get("mini/source.js"));
    assert([...files.values()].reduce((n,v)=>n+Buffer.byteLength(v),0)<2*1024*1024);
    await mkdir(dest);
    phone=dest+"/phone";
    qr=dest+"/preview.png";
    for(const [key,data] of files){
      await save(phone+"/"+key,data);
    }
  }
  stage="identity";
  await checkIdentity(phone);
  stage="preview";
  wx("preview --project "+phone+" --qr-format image --qr-output "+qr);
  assert((await readFile(qr)).length>500);
  console.log("verified",new Date(until).toLocaleString("zh-CN"));
}
run().catch(e=>{console.log(stage,e.name,e.status);process.exitCode=1;});
