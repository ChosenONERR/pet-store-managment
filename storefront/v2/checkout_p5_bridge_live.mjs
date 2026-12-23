// Single-use CloudBase call trial. Both functions have the same hard stop.
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdir,readFile,writeFile,readdir} from "node:fs/promises";
import {resolve,dirname,join} from "node:path";
import {createHash} from "node:crypto";
import {inflateRawSync} from "node:zlib";
import {settings} from "./shelf_private.mjs";
import {orderHandler,payHandler} from "./checkout_p5_bridge.cjs";

const order="checkoutP5BridgeOrder",pay="checkoutP5BridgePay";
const dir=resolve("outputs/checkout_p5_bridge01");
const mode=process.argv[2];
const save=(path,body)=>writeFile(path,body,{flag:"wx",mode:path.endsWith("scf_bootstrap")?0o755:0o600});
const exec=promisify(execFile);
const json=async path=>JSON.parse(await readFile(path,"utf8"));
const digest=rules=>createHash("sha256").update(JSON.stringify(rules,Object.keys(rules).concat("invoke").sort())).digest("hex");
const beijing=ms=>new Date(ms+28800000).toISOString().slice(0,19).replace("T"," ");
let stage="preflight";

async function run(){
  assert(["deploy","repair-sdk","verify"].includes(mode));
  const {env}=await settings();
  assert(/^xingban-pet-[a-z0-9]{17}$/.test(env));
  const local=await exec("cmd.exe",["/d","/c","npm.cmd exec --offline --yes --package=@cloudbase/cli@3.10.1 -- where.exe tcb"],
    {windowsHide:true,timeout:30000});
  const cache=resolve(process.env.LOCALAPPDATA,"npm-cache","_npx").toLowerCase();
  const bin=local.stdout.split(/\r?\n/).map(p=>dirname(p)).find(p=>p.toLowerCase().startsWith(cache+"\\")&&
    /^[a-z0-9]{16}\\node_modules\\\.bin$/i.test(p.slice(cache.length+1)));
  assert(bin);
  const cli=join(bin,"../@cloudbase/cli");
  assert.equal((await json(join(cli,"package.json"))).version,"3.10.1");
  async function tcb(...args){
    const {stdout}=await exec(process.execPath,[join(cli,"bin/tcb"),...args,"--env-id",env,"--json"],
      {windowsHide:true,timeout:180000,maxBuffer:8*1024*1024});
    const obj=JSON.parse(stdout);
    assert(!obj.error&&obj.success!==false);
    const data=obj.data??obj;
    const result=data.Response??data;
    assert(!result.Error);
    return result;
  }
  const api=(act,extra={})=>tcb("api","tcb",act,"--body",JSON.stringify({EnvId:env,ResourceType:"FUNCTION",...extra}));
  async function acl(){
    const r=await api("DescribeSecurityRule");
    assert.equal(r.AclTag,"CUSTOM");
    const rules=JSON.parse(r.Rule);
    assert.equal(rules["*"].invoke.replace(/\s+/g,""),"auth!=null&&auth.loginType!='ANONYMOUS'");
    assert(Object.values(rules).every(rule=>Object.keys(rule).join()==="invoke"));
    return rules;
  }
  async function list(){
    const r=await tcb("fn","list");
    assert.equal(r.TotalCount,r.Functions.length);
    return r.Functions.map(f=>f.FunctionName);
  }
  const routes=async()=>assert.deepEqual(await tcb("gateway","route","list"),[]);
  stage="rules and inventory";
  const [initial,names]=await Promise.all([acl(),list(),routes()]);
  if(mode==="deploy"){
    assert([pay,order].every(n=>!names.includes(n)&&!Object.hasOwn(initial,n)));
    await mkdir(dir);
    await save(dir+"/start.json",JSON.stringify({start:Date.now(),previous:digest(initial)}));
  }
  const {start,previous}=await json(dir+"/start.json");
  const active=()=>assert(Number.isSafeInteger(start)&&Date.now()>=start&&Date.now()<start+7200000);
  active();
  console.log("Beijing",beijing(start),"to",beijing(start+7200000));
  const files={
    pay:{
      "index.js":'const http=require("node:http");\n'+payHandler.toString()+
        '\nhttp.createServer(payHandler('+start+','+JSON.stringify(env)+')).listen(9000,"0.0.0.0");\n',
      scf_bootstrap:"#!/bin/bash\nexec /var/lang/node20/bin/node index.js\n"
    },
    order:{
      "index.js":orderHandler.toString()+'\nlet app;\nexports.main=orderHandler('+start+',async options=>{\n'+
        '  if(!app)app=require("@cloudbase/js-sdk").init({env:'+JSON.stringify(env)+',endPointMode:"GATEWAY"});\n'+
        '  return app.callFunction(options,undefined,{timeout:4500,retryOptions:{retries:0}});\n});\n',
      "package.json":JSON.stringify({name:"p5bridgeorder",private:true,main:"index.js",
        dependencies:{"@cloudbase/js-sdk":"3.11.4","@cloudbase/signature-nodejs":"2.2.2",ws:"8.23.4",jsonwebtoken:"9.0.3"}})
    }
  };
  const original="9f7c3b13b80aebeeed7c355ae4daf615d280f49b7420d0b790bf3fcff87d24ae";
  const revision=mode==="repair-sdk" || (await readdir(dir)).includes("pay_sdk");
  for(const [pkg,parts] of Object.entries(files)){
    const base=dir+"/"+(pkg==="pay"&&revision?"pay_sdk":pkg);
    if(mode==="deploy" || (mode==="repair-sdk"&&pkg==="pay"&&!(await readdir(dir)).includes("pay_sdk"))){
      await mkdir(base);
      for(const [key,data] of Object.entries(parts))await save(base+"/"+key,data);
    }
    const entries=await readdir(base,{withFileTypes:true});
    assert(entries.every(e=>e.isFile()));
    assert.deepEqual(entries.map(e=>e.name).sort(),Object.keys(parts).sort());
    for(const [key,data] of Object.entries(parts))assert.equal(await readFile(base+"/"+key,"utf8"),data);
  }
  const expected={...initial,[order]:{invoke:false},[pay]:{invoke:false}};
  async function verifyRules(){
    const current=await acl();
    assert.deepEqual(current,expected);
    const rest=Object.fromEntries(Object.entries(current).filter(([n])=>n!==order&&n!==pay));
    assert.equal(digest(rest),previous);
    console.log("both SDK deny rules verified; existing rules unchanged");
  }
  if(mode==="deploy"){
    stage="add two named restrictions";
    assert.equal(digest(initial),previous);
    assert.deepEqual(await acl(),initial);
    active();
    await api("ModifySecurityRule",{AclTag:"CUSTOM",Rule:JSON.stringify(expected)});
    await verifyRules();
    for(const [name,pkg] of [[pay,"pay"],[order,"order"]]){
      stage="deploy "+pkg;
      assert(!(await list()).includes(name));
      active();
      await tcb("fn","deploy",name,"--dir",dir+"/"+pkg,"--runtime","Nodejs20.19","--install-dependency",
        String(pkg==="order"),...(pkg==="pay"?["--httpFn"]:[]));
      console.log(pkg,"deployment returned");
    }
    stage="deployment readback";
    await Promise.all([verifyRules(),routes()]);
    return;
  }
  stage="remote check";
  const [a,b]=await Promise.all([tcb("fn","detail",order),tcb("fn","detail",pay),verifyRules()]);
  assert(a.Type==="Event"&&b.Type==="HTTP"&&a.Handler==="index.main");
  for(const item of [a,b])assert(item.Status==="Active"&&item.Triggers?.length===0&&item.Runtime==="Nodejs20.19");
  const clean=s=>String(s).replaceAll("\r","").trim();
  assert.equal(clean(a.CodeInfo),clean(files.order["index.js"]));
  console.log("entry verified, no triggers or gateway routes");
  if(mode==="repair-sdk"){
    stage="validate original HTTP package";
    const {CodeSha256}=await tcb("api","scf","GetFunctionAddress","--body",
      JSON.stringify({Namespace:env,FunctionName:pay}));
    assert.equal(CodeSha256,original);
    assert(!(await readdir(dir)).includes("verified.json"));
    await verifyRules();
    active();
    stage="update mock HTTP code only";
    // Code-only API: do not depend on the CLI's interactive project prompts.
    const {stdout:zip}=await exec(join(process.env.SystemRoot,"System32","tar.exe"),
      ["-cf","-","--format","zip","-b","1","-C",dir+"/pay_sdk","index.js","scf_bootstrap"],
      {encoding:"buffer",windowsHide:true});
    const end=zip.lastIndexOf(Buffer.from("504b0506","hex"));
    assert(end>0 && zip.readUInt16LE(end+10)===2 && zip.readUInt16LE(end+20)===0);
    for(const [name,source] of Object.entries(files.pay)){
      const pos=zip.indexOf(name)-30;
      assert(pos>=0 && zip.readUInt16LE(pos+8)===8);
      const offset=pos+30+zip.readUInt16LE(pos+26)+zip.readUInt16LE(pos+28);
      assert.equal(inflateRawSync(zip.subarray(offset)).toString(),source);
    }
    const boot=zip.lastIndexOf(Buffer.from("504b0102","hex"));
    assert(boot>0 && zip.subarray(boot+46,boot+59).toString()==="scf_bootstrap");
    // Windows tar omits the executable bit; the HTTP runtime starts this file on Linux.
    zip[boot+5]=3;
    zip.writeUInt16LE(0o100755,boot+40);
    active();
    await tcb("api","scf","UpdateFunctionCode","--body",JSON.stringify({
      Namespace:env,FunctionName:pay,ZipFile:zip.subarray(0,end+22).toString("base64")
    }));
    console.log("mock code update returned");
    return;
  }
  async function invoke(op){
    stage=op??"reject empty";
    active();
    const args=op?["-d",JSON.stringify({batch:start,op})]:[];
    const reply=await tcb("fn","invoke",order,...args);
    assert(reply.InvokeResult===0&&!reply.ErrMsg);
    const result=typeof reply.RetMsg==="string"?JSON.parse(reply.RetMsg):reply.RetMsg;
    if(result?.unconfirmed&&/^[A-Za-z_]{1,36}$/.test(result.reason))console.log("unconfirmed",result.reason);
    active();
    return result;
  }
  assert.deepEqual(await invoke(),{denied:true});
  console.log("empty input denied");
  for(const op of ["quote","quote","mismatch"]){
    const status=op==="quote"?"MATCH":"AMOUNT_REJECTED";
    assert.deepEqual(await invoke(op),{simulation:true,status});
    console.log("mock",status);
  }
  await save(dir+"/verified.json",JSON.stringify({start,verifiedAt:Date.now(),matched:2,mismatchRejected:1,emptyDenied:true}));
}
run().catch(e=>{
  const known=["EEXIST","ENOENT","ERR_ASSERTION","ETIMEDOUT","ERR_INVALID_ARG_TYPE"];
  console.error(stage,known.includes(e.code)?e.code:"unavailable");
  process.exitCode=1;
});
