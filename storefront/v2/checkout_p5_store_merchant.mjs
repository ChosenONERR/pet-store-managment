// Candidate staging only: no environment changes, activations, orders or schedules.
import {storeCloud} from "./checkout_p5_store_db.mjs";
import {cartBundle} from "./checkout_p5_cart_bundle.mjs";
import {centPolicy} from "./checkout_p5_store_cent.mjs";
import {path} from "./checkout_p5_notice.mjs";
import {readFile,mkdir,writeFile,readdir} from "node:fs/promises";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {resolve,join} from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
import {checkUnused,trigger,earliest} from "./checkout_p5_store_pickup.mjs";
const base=resolve("outputs/checkout_store_server01"),root=join(base,"pickup02");
const old=resolve("outputs/checkout_p5_centmall01");
const names={pay:"petstar-pay-2zyv7xbn-demo-scfweb",timer:"checkoutP5CartTick01"};
const mode=process.argv[2];
const read=async file=>JSON.parse(await readFile(file,"utf8"));
const save=(file,data)=>writeFile(file,data,{flag:"wx",mode:0o600});
let stage="config";
async function run(){
  assert(process.argv[3]==="pickup02"&&["prepare","check","pay","timer","verify"].includes(mode));
  assert(Date.now()<earliest+3600000);
  const {cli,api,pair,table,db,access}=await storeCloud();
  const {env}=pair;
  const previous=await read(join(old,"state.json"));
  const cfg=await read(join(base,"checkoutStoreOrder/policy.json"));
  assert.deepEqual(pair,cfg.pair);
  assert(previous.start+7200000<Date.now()&&previous.owner===pair.owner&&previous.mchid===cfg.policy.mchid);
  assert(cfg.policy.collection===table&&cfg.policy.shopOwner===pair.owner&&cfg.policy.env===env);
  const active=await read("outputs/xingban_shelf_candidate/active.json");
  assert(active.revision===cfg.policy.revision&&active.at===cfg.policy.updatedAt);
  centPolicy(cfg.policy,cfg.shelf,earliest+3600000,2);
  stage="package";
  if(mode==="prepare")await mkdir(root);
  const bundle=await cartBundle(),packages={};
  for(const role of Object.keys(names)){
    const dir=join(root,role),files=packages[role]={};
    const prefix=role==="pay"?"private/":"timer/";
    for(const [key,body] of bundle)if(key.startsWith(prefix)&&!key.endsWith("/index.mjs"))
      files[key.slice(prefix.length)]=body;
    if(role==="pay"){
      for(const k of ["store_cent","store_access","store_pick"])
        files["checkout_p5_"+k+".mjs"]=await readFile(new URL("checkout_p5_"+k+".mjs",import.meta.url));
      files.scf_bootstrap=await readFile(join(old,"pay/scf_bootstrap"));
    }
    files["host.cjs"]=await readFile(new URL("checkout_p5_store_host.cjs",import.meta.url));
    files["package.json"]=await readFile(join(old,role,"package.json"));
    files["policy.json"]=JSON.stringify(role==="pay"?{...cfg,url:previous.url}:cfg.policy);
    files["index.js"]='const cloud=require("wx-server-sdk");cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});const host=require("./host.cjs"),cfg=require("./policy.json");'+
      (role==="pay"?'host.listen(cloud,cfg);':'exports.main=event=>host.timer(cloud,cfg,event);');
    if(mode==="prepare")await mkdir(dir);
    for(const [file,body] of Object.entries(files)){
      if(mode==="prepare")await save(join(dir,file),body);
      assert((await readFile(join(dir,file))).equals(Buffer.from(body)));
    }
    const contents=await readdir(dir,{withFileTypes:true});
    assert(contents.length===Object.keys(files).length&&contents.every(f=>f.isFile()&&Object.hasOwn(files,f.name)));
    new Function(files["index.js"]);
    new Function(String(files["host.cjs"]));
  }
  await import(pathToFileURL(join(root,"pay/checkout_p5_store_cent.mjs")));
  await import(pathToFileURL(join(root,"timer/checkout_p5_cart_access.mjs")));
  if(mode==="prepare")return console.log("isolated packages validated; no changes online");
  stage="preflight";
  const scf=(op,role,data={})=>cli("api","scf",op,"--body",JSON.stringify({Namespace:env,FunctionName:names[role],...data}));
  const version=async role=>(await scf("GetFunctionAddress",role)).CodeSha256;
  const [security,routes,acl,pay,timer,rows,detail]=await Promise.all([
    api("DescribeSecurityRule",{ResourceType:"FUNCTION"}),cli("gateway","route","list"),access(),
    version("pay"),version("timer"),
    checkUnused(db,cfg.policy),
    cli("fn","detail",names.timer)]);
  const rules=JSON.parse(security.Rule);
  assert(acl==="ADMINONLY"&&rows===undefined&&rules[names.pay].invoke===false&&
    rules[names.timer].invoke===false&&rules.checkoutP5WechatNotice.invoke===false);
  assert(detail.Triggers.some(t=>t.TriggerName==="StoreCheck01")&&!detail.Triggers.some(t=>t.TriggerName===trigger));
  assert(routes.length===1&&routes[0].Path===path&&routes[0].Enable&&routes[0].UpstreamResourceName==="checkoutP5WechatNotice"&&
    "https://"+routes[0].domain+path===previous.url);
  const live={pay,timer};
  for(const key of Object.keys(names)){
    const done=mode==="verify"||mode==="timer"&&key==="pay";
    const receipt=await read(join(done?root:join(base,"merchant"),key+".json"));
    assert(typeof receipt.version==="string"&&live[key]===receipt.version);
  }
  if(mode==="check")return console.log("payment and timer staging preflight passed");
  if(mode==="verify"){
    stage="private link";
    assert.equal(detail.CodeInfo.trim(),packages.timer["index.js"].trim());
    const r=await cli("fn","invoke",names.timer,"-d",JSON.stringify({Type:"Timer",TriggerName:trigger,checkOnly:true}));
    assert.equal((typeof r.RetMsg==="string"?JSON.parse(r.RetMsg):r.RetMsg)?.locked,true);
    return console.log("verified client-denied private link; payment locked, no candidate trigger");
  }
  stage="archive";
  const files=Object.keys(packages[mode]);
  const {stdout:zip}=await promisify(execFile)(join(process.env.SystemRoot,"System32/tar.exe"),
    ["-cf","-","--format","zip","-b","1","-C",join(root,mode),...files],
    {encoding:"buffer",windowsHide:true,maxBuffer:8000000});
  const end=zip.lastIndexOf(Buffer.from("504b0506","hex"));
  assert(end>0&&zip.readUInt16LE(end+10)===files.length);
  if(mode==="pay"){
    const pos=zip.lastIndexOf("scf_bootstrap")-46;
    assert.equal(zip.readUInt32LE(pos),0x02014b50);
    zip[pos+5]=3;zip.writeUInt16LE(0o100755,pos+40);
  }
  stage="code "+mode;
  assert(!(await readdir(root)).includes(mode+".json"));
  assert.equal(await version(mode),live[mode]);
  await scf("UpdateFunctionCode",mode,{InstallDependency:"TRUE",ZipFile:zip.subarray(0,end+22).toString("base64")});
  stage="readback "+mode;
  for(let i=0;i<14;i++){
    await new Promise(r=>setTimeout(r,4500));
    const fn=await cli("fn","detail",names[mode]).catch(()=>null);
    if(fn?.Status!=="Active")continue;
    const updated=await version(mode);
    if(!updated||updated===live[mode])continue;
    if(mode==="timer")assert.equal(fn.CodeInfo.trim(),packages.timer["index.js"].trim());
    await save(join(root,mode+".json"),JSON.stringify({version:updated}));
    return console.log(mode,"active, candidate locked");
  }
  throw Error("unconfirmed");
}
run().catch(e=>{console.error("stopped:",stage,e.code??e.name,e.stack?.match(/store_merchant\.mjs:\d+/)?.[0]);process.exitCode=1;});
