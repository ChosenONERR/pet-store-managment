// One approved code-only update; no secrets, data writes or merchant API calls.
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdir,readFile,writeFile,readdir} from "node:fs/promises";
import {resolve,dirname,join} from "node:path";
import {createHash} from "node:crypto";
import {inflateRawSync,crc32,deflateRawSync} from "node:zlib";
import {settings} from "./shelf_private.mjs";

const pay="petstar-pay-2zyv7xbn-demo-scfweb",tick="checkoutP5WechatRecovery";
const original="58cb1a327ca4184f1c21aa6dc7b6466d4d624ff71a3fb4d7c0c04d6bee60f5cd";
const mode=process.argv[2],dir=resolve("outputs/checkout_p5_restricted"),folder=dir+"/tick";
const hash=b=>createHash("sha256").update(b).digest("hex");
const save=(name,data)=>writeFile(dir+"/"+name,data,{flag:"wx",mode:0o600});
const read=name=>readFile(dir+"/"+name);
const source=name=>readFile(new URL(name,import.meta.url));
const exec=promisify(execFile);
let stage="preflight";

// Retain the hash-pinned template's dependencies byte for byte. Only the
// restricted bootstrap and its imports are reachable, not the Express router.
function packageCode(zip,files){
  assert.equal(hash(zip),original);
  const end=zip.lastIndexOf(Buffer.from("504b0506","hex"));
  const start=zip.readUInt32LE(end+16);
  const central=[],parts=[];
  let offset=0,boot=0;
  for(let p=start;p<end;){
    assert.equal(zip.readUInt32LE(p),0x02014b50);
    const n=zip.readUInt16LE(p+28),name=zip.toString("utf8",p+46,p+46+n);
    const next=p+46+n+zip.readUInt16LE(p+30)+zip.readUInt16LE(p+32);
    if(name==="scf_bootstrap")boot++;
    else if(name.startsWith("node_modules/")){
      const entry=Buffer.from(zip.subarray(p,next)),o=entry.readUInt32LE(42);
      assert.equal(zip.readUInt32LE(o),0x04034b50);
      assert(!name.includes("..")&&!name.includes("\\"));
      const stop=o+30+zip.readUInt16LE(o+26)+zip.readUInt16LE(o+28)+entry.readUInt32LE(20);
      const bytes=zip.subarray(o,stop+((entry.readUInt16LE(8)&8)?16:0));
      entry.writeUInt32LE(offset,42);
      central.push(entry);
      parts.push(bytes);
      offset+=bytes.length;
    }
    p=next;
  }
  assert.equal(boot,1);
  for(const [name,source] of Object.entries(files)){
    const raw=Buffer.from(source),packed=deflateRawSync(raw),label=Buffer.from(name);
    const header=Buffer.alloc(30),entry=Buffer.alloc(46);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20,4);header.writeUInt16LE(8,8);header.writeUInt16LE(33,12);
    header.writeUInt32LE(crc32(raw),14);header.writeUInt32LE(packed.length,18);
    header.writeUInt32LE(raw.length,22);header.writeUInt16LE(label.length,26);
    entry.writeUInt32LE(0x02014b50);entry.writeUInt16LE(0x0314,4);
    header.copy(entry,6,4,30);
    entry.writeUInt16LE(name==="scf_bootstrap"?0o100755:0o100644,40);
    entry.writeUInt32LE(offset,42);
    central.push(Buffer.concat([entry,label]));
    parts.push(header,label,packed);
    offset+=header.length+label.length+packed.length;
    assert.deepEqual(inflateRawSync(packed),raw);
  }
  const index=Buffer.concat(central),tail=Buffer.alloc(22);
  tail.writeUInt32LE(0x06054b50);tail.writeUInt16LE(central.length,8);tail.writeUInt16LE(central.length,10);
  tail.writeUInt32LE(index.length,12);tail.writeUInt32LE(offset,16);
  return Buffer.concat([...parts,index,tail]);
}

async function run(){
  assert(["prepare","update","check","timer","schedule","verify"].includes(mode));
  const {env,appid}=await settings();
  const tool=await exec("cmd.exe",["/d","/c","npm.cmd exec --offline --yes --package=@cloudbase/cli@3.10.1 -- where.exe tcb"],{windowsHide:true});
  const bin=dirname(tool.stdout.split(/\r?\n/)[0]);
  assert(bin.toLowerCase().startsWith(resolve(process.env.LOCALAPPDATA,"npm-cache","_npx").toLowerCase()+"\\"));
  const cli=join(bin,"../@cloudbase/cli");
  assert.equal(JSON.parse(await readFile(join(cli,"package.json"))).version,"3.10.1");
  const exe=join(cli,"bin/tcb");
  async function tcb(args,largeBody){
    const opts={windowsHide:true,maxBuffer:8*1024*1024,timeout:155000,cwd:args[1]==="deploy"?dir:undefined};
    // ZIP bodies exceed the Windows command-line limit. Keep the package in
    // memory and supply the CLI's JSON argument through the child input pipe.
    const runner='const path=process.argv[1];process.argv[process.argv.indexOf("--body")+1]=require("node:fs").readFileSync(0,"utf8");require(path)';
    const task=exec(process.execPath,[...(largeBody?["-e",runner]:[]),exe,...args,"--env-id",env,"--json"],opts);
    if(largeBody)task.child.stdin.end(largeBody);
    const result=JSON.parse((await task).stdout);
    assert(!result.error&&result.success!==false);
    const data=result.data??result,r=data.Response??data;
    assert(!r.Error);
    return r;
  }
  const scf=(op,FunctionName,extra={})=>{
    const body=JSON.stringify({Namespace:env,FunctionName,...extra});
    return tcb(["api","scf",op,"--body",extra.ZipFile?"ZIP":body],extra.ZipFile&&body);
  };
  const rules=(op,extra={})=>tcb(["api","tcb",op,"--body",
    JSON.stringify({EnvId:env,ResourceType:"FUNCTION",...extra})]);
  async function acl(){
    const a=await rules("DescribeSecurityRule");
    assert.equal(a.AclTag,"CUSTOM");
    const v=JSON.parse(a.Rule);
    assert.deepEqual(v[pay],{invoke:false});
    return v;
  }
  const address=()=>scf("GetFunctionAddress",pay);
  const [f,a,access,routes,list]=await Promise.all([tcb(["fn","detail",pay]),address(),acl(),
    tcb(["gateway","route","list"]),tcb(["fn","list","--limit","60"])]);
  assert.deepEqual(routes,[]);
  assert(f.Status==="Active"&&f.Type==="HTTP"&&f.Runtime==="Nodejs20.19"&&!f.Triggers?.length);
  const vars=Object.fromEntries(f.Environment.Variables.map(v=>[v.Key,v.Value]));
  assert(vars.appId===appid&&vars.notifyURLPayResourceName===pay&&vars.notifyURLRefundsResourceName===pay&&
    vars.notifyURLCallbackType==="system"&&vars.wxPayPublicKeyId.startsWith("PUB_KEY_ID_"));
  assert.equal(list.TotalCount,list.Functions.length);
  const exists=list.Functions.some(x=>x.FunctionName===tick);
  const files={
    scf_bootstrap:"#!/bin/bash\nexec /var/lang/node20/bin/node ./restricted.cjs\n",
    "restricted.cjs":'import("./checkout_p5_restricted.mjs").then(m=>m.listen(process.env,require("wechatpay-node-v3"))).catch(()=>process.exit(1));\n'
  };
  for(const key of ["restricted","pay_common","wechat"]){
    const name="checkout_p5_"+key+".mjs";
    files[name]=await source(name);
  }
  const fingerprint=obj=>hash(JSON.stringify(Object.entries(obj).sort()));
  if(mode==="prepare"){
    stage="backup";
    assert(!exists&&!Object.hasOwn(access,tick)&&a.CodeSha256===original);
    const url=new URL(a.Url);
    assert(url.protocol==="https:"&&url.hostname.endsWith(".myqcloud.com"));
    const zip=Buffer.from(await (await fetch(url,{redirect:"error"})).arrayBuffer());
    const code=packageCode(zip,files);
    await mkdir(dir);
    await save("template.zip",zip);
    await save("restricted.zip",code);
    await save("plan.json",JSON.stringify({previous:fingerprint(access),at:Date.now(),digest:hash(code)}));
    return console.log("pinned backup and restricted package ready");
  }
  stage="code match";
  const plan=JSON.parse(await read("plan.json"));
  const code=packageCode(await read("template.zip"),files);
  assert(hash(code)===plan.digest&&code.equals(await read("restricted.zip")));
  const prior={...access};
  delete prior[tick];
  assert.equal(fingerprint(prior),plan.previous);
  const active=()=>assert(Date.now()>=plan.at&&Date.now()-plan.at<7200000);
  if(mode==="update"){
    assert(!exists&&a.CodeSha256===original&&!access[tick]);
    active();
    stage="update code only";
    await scf("UpdateFunctionCode",pay,{ZipFile:code.toString("base64"),InstallDependency:"FALSE"});
    return console.log("update accepted");
  }
  // SCF repacked the ZIP. All 1,439 entry names and uncompressed contents
  // were compared to the pinned local archive after deployment.
  assert.equal(plan.digest,"6ca0ffe21c0f927f6b5d2f9ddcaa622b4733936f3921a1a61d65414bc7df6172");
  assert.equal(a.CodeSha256,"23e1bc2acd16f6f39dafc7405b850b70b866b6d271e0d64e0800525001dc76b9");
  async function checkHttp(){
    stage="readiness";
    const invoke=async (data,status)=>{
      const response=await tcb(["fn","invoke",pay,"-X","POST","-d",JSON.stringify(data)]);
      const value=response.body;
      const obj=typeof value==="string"?JSON.parse(value):value;
      assert.equal(Number(response.status),status);
      return obj;
    };
    assert.deepEqual(await invoke({_action:"p5_locked_status"},200),{code:"P5_LOCKED",order:false,refund:false,query:false});
    stage="negative checks";
    assert.equal((await invoke({_action:"wxpay_order"},403)).code,"DENIED");
    assert.equal((await invoke({_action:"wxpay_refund"},403)).code,"DENIED");
    assert.equal((await invoke({ParsedNotify:{event_type:"TRANSACTION.SUCCESS"}},500)).code,"FAIL");
    console.log("restricted integration and callback rejection verified");
  }
  if(mode==="check")return checkHttp();
  const triggerName="P5WechatLockedCheck";
  const name="index.js";
  const contents={"package.json":JSON.stringify({name:"p5wechatrecovery",main:name,private:true,
    dependencies:{"@cloudbase/js-sdk":"3.11.4","@cloudbase/signature-nodejs":"2.2.2",ws:"8.23.4",jsonwebtoken:"9.0.3",
      "wx-server-sdk":"3.0.1",sax:"1.8.1"},overrides:{sax:"1.8.1"}}),
    "shelf_caller.cjs":await source("shelf_caller.cjs")};
  for(const part of ["cloudbase_pay","wechat","connector","binding","gateway","gateway_store","reconcile","pay_common","prepay","refund"]){
    const key="checkout_p5_"+part+".mjs";
    contents[key]=await source(key);
  }
  const policy={env,payFunction:pay,until:plan.at+7200000,policy:null,triggerName};
  contents[name]=Buffer.from('exports.main=async event=>{try{const {wechatRecoveryHandler}=await import("./checkout_p5_cloudbase_pay.mjs");return await wechatRecoveryHandler('+
    JSON.stringify(policy)+')(event);}catch{return {unconfirmed:true};}};\n');
  const config=JSON.stringify({envId:env,functionRoot:".",functions:[{name:tick,runtime:"Nodejs20.19",handler:"index.main",timeout:15}]});
  if(mode==="timer"){
    stage="timer package";
    assert(!exists&&!access[tick]);
    await checkHttp();
    await mkdir(folder);
    await save("cloudbaserc.json",config);
    for(const [k,v] of Object.entries(contents))await save("tick/"+k,v);
  }
  assert.deepEqual((await readdir(folder)).sort(),Object.keys(contents).sort());
  for(const [k,v] of Object.entries(contents))assert((await read("tick/"+k)).equals(Buffer.from(v)));
  assert.equal(String(await read("cloudbaserc.json")),config);
  const expected={...prior,[tick]:{invoke:false}};
  if(mode==="timer"){
    stage="lock new function";
    assert.deepEqual(await acl(),access);
    active();
    await rules("ModifySecurityRule",{AclTag:"CUSTOM",Rule:JSON.stringify(expected)});
    assert.deepEqual(await acl(),expected);
    console.log("new function locked; other rules unchanged");
    stage="deploy timer";
    active();
    await tcb(["fn","deploy",tick,"--dir",folder,"--runtime","Nodejs20.19","--install-dependency","true"]);
    return console.log("timer service deployed");
  }
  stage="verify recovery";
  assert.deepEqual(access,expected);
  assert(exists);
  const service=await tcb(["fn","detail",tick]);
  assert(service.Type==="Event"&&service.Status==="Active"&&service.Handler==="index.main"&&
    service.CodeInfo.trim()===String(contents[name]).trim());
  async function invoke(event){
    const reply=await tcb(["fn","invoke",tick,"-d",JSON.stringify(event)]);
    assert(reply.InvokeResult===0&&!reply.ErrMsg);
    return typeof reply.RetMsg==="string"?JSON.parse(reply.RetMsg):reply.RetMsg;
  }
  assert.deepEqual(await invoke({op:"unknown"}),{denied:true});
  active();
  assert.deepEqual(await invoke({Type:"Timer",TriggerName:triggerName}),{state:"idle",locked:true});
  console.log("timer -> HTTP lock confirmed; arbitrary input denied");
  if(mode==="schedule"){
    stage="schedule";
    assert(!service.Triggers?.length);
    const at=Math.ceil((Date.now()+55000)/60000)*60000;
    const d=new Date(at+28800000);
    const cron=[0,d.getUTCMinutes(),d.getUTCHours(),d.getUTCDate(),d.getUTCMonth()+1,"*",d.getUTCFullYear()].join(" ");
    assert(at+60000<policy.until);
    await save("trigger.json",JSON.stringify({at,cron}));
    await scf("CreateTrigger",tick,{Type:"timer",TriggerName:triggerName,TriggerDesc:cron,Enable:"OPEN"});
    console.log("one dated trigger accepted",d.toISOString().slice(11,19));
  }else{
    const t=JSON.parse(await read("trigger.json"));
    assert(service.Triggers?.length===1&&service.Triggers[0].TriggerName===triggerName&&
      service.Triggers[0].TriggerDesc.includes(t.cron));
    console.log("dated trigger and scope verified");
  }
}
run().catch(e=>{
  console.error(stage,["ENOENT","EEXIST","ERR_ASSERTION","ETIMEDOUT"].includes(e.code)?e.code:"unconfirmed",
    e.stack?.match(/restricted_live\.mjs:(\d+)/)?.[1]??"");
  process.exitCode=1;
});
