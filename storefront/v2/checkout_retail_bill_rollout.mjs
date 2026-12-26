// One approved, private, code-only upgrade. Never run the historical opening/deploy flow.
import {readFile,writeFile,mkdir,readdir} from "node:fs/promises";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import assert from "node:assert/strict";
import {storeCloud} from "./checkout_p5_store_db.mjs";
import {connect} from "./checkout_retail_daily.mjs";

const base=resolve("outputs/checkout_store_retail01"),root=join(base,"bill01");
const live={pay:join(base,"open01"),timer:join(base,"stage01")};
const names={pay:"petstar-pay-2zyv7xbn-demo-scfweb",timer:"checkoutP5CartTick01"};
const roles=Object.keys(names);
const read=async f=>JSON.parse(await readFile(f,"utf8"));
const save=(f,data)=>writeFile(f,data,{flag:"wx",mode:0o600});
const source=f=>readFile(new URL(f,import.meta.url));
const receipt=r=>join(root,r+".json");
let stage="local";
async function packageOf(role){
  const dir=join(live[role],role),files={};
  for(const name of await readdir(dir)){
    assert(/^[a-z0-9_.]+$/.test(name));
    files[name]=await readFile(join(dir,name));
  }
  if(role==="timer"){
    files["index.js"]=await source("checkout_p5_retail_admin.cjs");
  }else{
    // No shipment reporting or other unreleased changes from the working tree.
    const k="checkout_p5_retail.mjs",old=files[k].toString(),next=(await source(k)).toString();
    const anchor='    if(!["store_status"';
    const from=old.indexOf('    if(action==="store_bill")'),to=old.indexOf(anchor);
    const i=next.indexOf('    if(action==="store_bill"'),j=next.indexOf(anchor);
    assert(from>0&&to>from&&i>0&&j>i);
    const branch=next.slice(i,j);
    assert(branch.includes("store_daily_bill")&&!/shipping|pickup|refund|store_customer/.test(branch));
    files[k]=Buffer.from(old.slice(0,from)+branch+old.slice(to));
    for(const file of ["checkout_p5_retail_bill.mjs","checkout_p5_cart_bill.mjs"]){
      assert(files[file]);
      files[file]=await source(file);
    }
  }
  return files;
}
async function archive(role,files,write){
  const dir=join(root,role),keys=Object.keys(files);
  if(write){
    await mkdir(dir);
    for(const k of keys)await save(join(dir,k),files[k]);
  }
  assert.deepEqual((await readdir(dir)).sort(),[...keys].sort());
  for(const k of keys)assert(files[k].equals(await readFile(join(dir,k))));
  if(role==="pay"){
    const {paymentHost}=await import(pathToFileURL(join(dir,"checkout_p5_retail.mjs")));
    const host=await paymentHost({},JSON.parse(files["policy.json"]),{});
    assert.deepEqual(await host({_action:"store_daily_bill",date:"bad"}),{ok:false,stage:"not_due"});
    assert.deepEqual(await host({_action:"bad"}),{denied:true});
  }
  const {stdout:zip}=await promisify(execFile)(join(process.env.SystemRoot,"System32/tar.exe"),
    ["-cf","-","--format","zip","-b","1","-C",dir,...keys],{encoding:"buffer",windowsHide:true,maxBuffer:8000000});
  const end=zip.lastIndexOf(Buffer.from("504b0506","hex"));
  assert(end>0&&zip.readUInt16LE(end+10)===keys.length);
  if(role==="pay"){
    const pos=zip.lastIndexOf("scf_bootstrap")-46;
    assert.equal(zip.readUInt32LE(pos),0x02014b50);
    zip[pos+5]=3;zip.writeUInt16LE(0o100755,pos+40);
  }
  return zip.subarray(0,end+22).toString("base64");
}
async function run(mode){
  assert(process.argv.length===3&&["check","pay","timer","verify","enable"].includes(mode));
  const list=await readdir(base);
  assert(!list.includes("daily_bill.json"));
  const done=list.includes("bill01")?await readdir(root):[];
  const pkg={pay:await packageOf("pay"),timer:await packageOf("timer")};
  const cfg=JSON.parse(pkg.pay["policy.json"]);
  assert(cfg.live===true&&cfg.policy.reportPickup===false&&cfg.policy.audience==="customers");
  stage="preflight";
  const {cli,api,pair,table,access}=await storeCloud();
  assert.deepEqual(pair,cfg.pair);
  assert(table===cfg.policy.collection&&JSON.parse(pkg.timer["policy.json"]).env===pair.env);
  const scf=(op,role,x={})=>cli("api","scf",op,"--body",JSON.stringify({Namespace:pair.env,FunctionName:names[role],...x}));
  const version=async role=>(await scf("GetFunctionAddress",role)).CodeSha256;
  const expected={};
  for(const r of roles){
    const updated=done.includes(r+".json");
    assert.equal(updated,["verify","enable"].includes(mode)||mode==="timer"&&r==="pay");
    expected[r]=(await read(updated?receipt(r):join(live[r],r+".json"))).version;
    assert(expected[r]);
  }
  const [security,acl,routes,...details]=await Promise.all([
    api("DescribeSecurityRule",{ResourceType:"FUNCTION"}),access(),cli("gateway","route","list"),
    ...roles.map(r=>cli("fn","detail",names[r])),...roles.map(version)]);
  const rules=JSON.parse(security.Rule);
  assert(acl==="ADMINONLY"&&rules[names.pay].invoke===false&&rules[names.timer].invoke===false);
  assert(routes.length===1&&routes[0].Enable&&routes[0].UpstreamResourceName==="checkoutP5WechatNotice"&&
    "https://"+routes[0].domain+routes[0].Path===cfg.url);
  for(const [i,r] of roles.entries()){
    assert.equal(details[i].Status,"Active");
    assert.equal(details[i+2],expected[r]);
  }
  async function status(){
    const {RetMsg}=await cli("fn","invoke",names.timer,"-d",JSON.stringify({check:"status"}));
    const s=typeof RetMsg==="string"?JSON.parse(RetMsg):RetMsg;
    assert(s.retail===true&&s.locked===false);
    console.log("private status: store open");
  }
  await status();
  if(mode==="check"){
    stage="package";
    if(!list.includes("bill01"))await mkdir(root);
    for(const r of roles)await archive(r,pkg[r],!done.includes(r));
    return console.log("packages and private preflight passed");
  }
  for(const r of roles)await archive(r,pkg[r],false);
  if(roles.includes(mode)){
    const zip=await archive(mode,pkg[mode],false);
    assert.equal(await version(mode),expected[mode]);
    stage="update "+mode;
    await scf("UpdateFunctionCode",mode,{InstallDependency:"TRUE",ZipFile:zip});
    stage="verify "+mode;
    for(let i=0;i<20;i++){
      await new Promise(res=>setTimeout(res,3000));
      const d=await cli("fn","detail",names[mode]).catch(()=>null);
      if(d?.Status!=="Active")continue;
      const v=await version(mode);
      if(!v||v===expected[mode])continue;
      if(mode==="timer")assert.equal(d.CodeInfo.trim(),pkg.timer["index.js"].toString().trim());
      await save(receipt(mode),JSON.stringify({version:v}));
      console.log(mode,"active");
      return status();
    }
    throw Error();
  }
  stage="accept";
  const config={approved:true,env:pair.env,start:"2026-12-25",...expected};
  const invoke=await connect(config);
  for(const [date,count,paid,refunded] of [["2026-12-23",2,2,2],["2026-12-24",3,450,51],["2026-12-25",0,0,0]]){
    stage="daily "+date;
    const result=await invoke(date);
    if(!result?.ok){
      console.log("stop",/^[a-z_0-9]{1,25}$/.test(result?.stage)?result.stage:"unconfirmed");
      throw Error();
    }
    assert.equal(result.date,date);
    assert.deepEqual([result.count,result.paidFen,result.refundedFen],[count,paid,refunded]);
    console.log(date,{count,paid,refunded});
  }
  if(mode==="enable"){
    stage="enable";
    const file=join(base,"daily_bill.json");
    await save(file,JSON.stringify(config));
    assert.deepEqual(await read(file),config);
    console.log("enabled");
  }
}
run(process.argv[2]).catch(e=>{
  const line=/checkout_retail_bill_rollout\.mjs:(\d+)/.exec(e.stack)?.[1];
  console.error("stopped",stage,line);process.exitCode=1;
});
