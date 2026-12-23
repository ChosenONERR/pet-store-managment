// One deployment, never re-run a completed mutation. No merchant operations.
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdir,readFile,readdir,writeFile} from "node:fs/promises";
import {resolve,join,dirname} from "node:path";
import {randomBytes,createHash} from "node:crypto";
import {settings} from "./shelf_private.mjs";
import {path} from "./checkout_p5_notice.mjs";
const exec=promisify(execFile),mode=process.argv[2];
const dir=resolve("outputs/checkout_p5_notice"),table="checkout_p5_wechat_notice01";
const pay="petstar-pay-2zyv7xbn-demo-scfweb",tick="checkoutP5WechatRecovery",notice="checkoutP5WechatNotice";
const before={pay:"23e1bc2acd16f6f39dafc7405b850b70b866b6d271e0d64e0800525001dc76b9",
  tick:"0801d1fa895f6ad697e398fe05c19ef60a50da73830cb286ea9e8c390541be16"};
const name="P5NoticeReadOnce";
const source=k=>readFile(new URL(k,import.meta.url),"utf8");
const save=(k,v)=>writeFile(join(dir,k),v,{flag:"wx",mode:0o600});
const json=async k=>JSON.parse(await readFile(join(dir,k),"utf8"));
const digest=v=>createHash("sha256").update(JSON.stringify(Object.entries(v).sort())).digest("hex");
let stage="inventory";
async function run(){
  const {env,appid,member:owner}=await settings();
  assert(/^[a-f0-9]{64}$/.test(owner));
  const bin=dirname((await exec("cmd.exe",["/d","/c","npm.cmd exec --offline --yes --package=@cloudbase/cli@3.10.1 -- where.exe tcb"],
    {windowsHide:true})).stdout.split(/\r?\n/)[0]);
  assert(bin.toLowerCase().startsWith(resolve(process.env.LOCALAPPDATA,"npm-cache","_npx").toLowerCase()+"\\"));
  const exe=join(bin,"../@cloudbase/cli/bin/tcb");
  async function cli(...args){
    const task=await exec(process.execPath,[exe,...args,"--env-id",env,"--json"],
      {timeout:170000,maxBuffer:8*1024*1024,cwd:args[1]==="deploy"?dir:undefined,windowsHide:true});
    const r=JSON.parse(task.stdout),d=r.data?.Response??r.data??r.Response??r;
    assert(!r.error&&r.success!==false&&!d.Error);
    return d;
  }
  const api=(op,extra)=>cli("api","tcb",op,"--body",JSON.stringify({EnvId:env,...extra}));
  const scf=(op,fn,extra={})=>cli("api","scf",op,"--body",JSON.stringify({Namespace:env,FunctionName:fn,...extra}));
  const addr=fn=>scf("GetFunctionAddress",fn);
  const rules=async()=>{const a=await api("DescribeSecurityRule",{ResourceType:"FUNCTION"});
    assert.equal(a.AclTag,"CUSTOM");return JSON.parse(a.Rule);};
  const db=async(command,type="COMMAND")=>(await cli("db","nosql","execute","--command",JSON.stringify([
    {TableName:table,CommandType:type,Command:JSON.stringify(command)}]))).results[0];
  const access=async()=>(await api("DescribeDatabaseACL",{CollectionName:table})).AclTag;
  const [f,routes,domains,acl,list,pa,ta]=await Promise.all([cli("fn","detail",pay),cli("gateway","route","list"),
    cli("gateway","domain","list"),rules(),cli("fn","list","--limit","60"),addr(pay),addr(tick)]);
  const domain=domains.find(d=>d.IsDefault&&d.Enable&&d.Status==="SUCCESS")?.Domain;
  assert(domain?.startsWith(env+"-")&&domain.endsWith(".app.tcloudbase.com"));
  const vars=Object.fromEntries(f.Environment.Variables.map(v=>[v.Key,v.Value]));
  assert(vars.appId===appid&&/^\d{10}$/.test(vars.merchantId)&&vars.notifyURLPayResourceName===pay&&
    vars.notifyURLRefundsResourceName===pay&&vars.notifyURLCallbackType==="system");
  assert(acl[pay]?.invoke===false&&acl[tick]?.invoke===false&&list.TotalCount===list.Functions.length);
  const exists=list.Functions.some(x=>x.FunctionName===notice);
  const prior={...acl};delete prior[notice];
  if(mode==="prepare"){
    assert(!exists&&!acl[notice]&&!routes.length&&pa.CodeSha256===before.pay&&ta.CodeSha256===before.tick);
    assert.deepEqual(await db({listCollections:1,filter:{name:table},nameOnly:true}),[]);
    await mkdir(dir);
    const orderId=randomBytes(16).toString("hex");
    await save("scope.json",JSON.stringify({created:Date.now(),orderId,previous:digest(acl)}));
  }
  const {created,orderId,previous}=await json("scope.json");
  assert(previous===digest(prior)&&/^[a-f0-9]{32}$/.test(orderId));
  const fresh=()=>assert(Date.now()>=created&&Date.now()<created+7200000);
  const policy={env,appid,owner,orderId,mchid:vars.merchantId,batch:orderId,until:created,
    payFunction:pay,noticeOnly:true,routesVerified:false};
  const fixed=JSON.stringify({policy,collectionName:table,triggerName:name});
  const tickPkg=await readFile(resolve("outputs/checkout_p5_restricted/tick/package.json"),"utf8");
  const core={"shelf_caller.cjs":await source("shelf_caller.cjs")};
  for(const p of ["cloudbase_pay","wechat","connector","binding","gateway","gateway_store","reconcile","pay_common","prepay","refund"]){
    const k="checkout_p5_"+p+".mjs";core[k]=await source(k);
  }
  const boot="#!/bin/bash\nexec /var/lang/node20/bin/node index.js\n";
  const sdk={"@cloudbase/js-sdk":"3.11.4","@cloudbase/signature-nodejs":"2.2.2",ws:"8.23.4",jsonwebtoken:"9.0.3"};
  const packages={
    pay:{...core,scf_bootstrap:boot,"package.json":JSON.stringify({name:"p5noticeprivate",private:true,
      dependencies:{"wechatpay-node-v3":"2.2.1","wx-server-sdk":"3.0.1",sax:"1.8.1"},overrides:{sax:"1.8.1"}}),
      "checkout_p5_restricted.mjs":await source("checkout_p5_restricted.mjs"),
      "index.js":'Promise.all([import("./checkout_p5_restricted.mjs"),import("./checkout_p5_cloudbase_pay.mjs")]).then(([web,orders])=>web.listen(process.env,require("wechatpay-node-v3"),scope=>orders.wechatNoticeTarget('+fixed+',scope))).catch(()=>process.exit(1));\n'},
    tick:{...core,"package.json":tickPkg,
      "index.js":'exports.main=async event=>{try{const m=await import("./checkout_p5_cloudbase_pay.mjs");return await m.wechatRecoveryHandler('+fixed+')(event);}catch{return {unconfirmed:true};}};\n'},
    notice:{scf_bootstrap:boot,"package.json":JSON.stringify({name:"p5notice",private:true,dependencies:sdk}),
      "checkout_p5_notice.mjs":await source("checkout_p5_notice.mjs"),
      "index.js":'const app=require("@cloudbase/js-sdk").init({env:'+JSON.stringify(env)+',endPointMode:"GATEWAY"});\n'+
        'import("./checkout_p5_notice.mjs").then(m=>m.listen(data=>app.callFunction({name:'+JSON.stringify(pay)+',method:"POST",header:{"X-Tcb-Webfn":"true","Content-Type":"application/json"},data},undefined,{timeout:4100,retryOptions:{retries:0}}))).catch(()=>process.exit(1));\n'}
  };
  const config=JSON.stringify({envId:env,functionRoot:".",functions:[{name:notice,runtime:"Nodejs20.19",timeout:8}]});
  if(mode==="prepare"){
    await save("cloudbaserc.json",config);
    for(const [part,files] of Object.entries(packages)){
      await mkdir(dir+"/"+part);
      for(const [key,data] of Object.entries(files))await save(part+"/"+key,data);
    }
    return console.log("scope clear; packages staged");
  }
  async function check(part){
    const files=packages[part],root=dir+"/"+part;
    assert.deepEqual((await readdir(root)).sort(),Object.keys(files).sort());
    for(const [key,v] of Object.entries(files))assert.equal(await readFile(join(root,key),"utf8"),v);
    return root;
  }
  if(mode==="db"){
    assert(!routes.length&&!exists&&pa.CodeSha256===before.pay&&ta.CodeSha256===before.tick);
    assert.deepEqual(await db({listCollections:1,filter:{name:table},nameOnly:true}),[]);
    fresh();stage="create";
    await db({create:table});
    if(await access()!=="ADMINONLY")await api("ModifyDatabaseACL",{CollectionName:table,AclTag:"ADMINONLY"});
    assert.equal(await access(),"ADMINONLY");
    stage="seed";
    await db({insert:table,documents:[{_id:orderId,batch:orderId,out_trade_no:orderId,appid,mchid:policy.mchid,
      openid:owner,until:created,rev:0,status:"pending",due:1,currency:"CNY"}]},"INSERT");
  }
  stage="verify lock";
  assert.equal(await access(),"ADMINONLY");
  const docs=await db({find:table,filter:{},limit:2},"QUERY"),row=docs[0];
  const num=v=>Number(v?.$numberDouble??v?.$numberInt??v?.$numberLong??v);
  assert(docs.length===1&&row._id===orderId&&num(row.until)===created&&num(row.rev)===0&&row.openid===owner&&
    row.status==="pending"&&!row.attempted&&!row.transaction_id&&!row.refund&&num(row.due)===1);
  console.log("admin only; one unattempted, expired lock");
  if(mode==="db")return;
  if(["pay","tick"].includes(mode)){
    const fn=mode==="pay"?pay:tick;
    assert(!routes.length&&!exists);
    const root=await check(mode);
    const {stdout:zip}=await exec(join(process.env.SystemRoot,"System32","tar.exe"),
      ["-cf","-","--format","zip","-b","1","-C",root,...Object.keys(packages[mode])],{encoding:"buffer",windowsHide:true});
    const end=zip.lastIndexOf(Buffer.from("504b0506","hex"));
    assert(end>0&&zip.readUInt16LE(end+10)===Object.keys(packages[mode]).length);
    if(mode==="pay"){
      const pos=zip.lastIndexOf("scf_bootstrap")-46;
      assert.equal(zip.readUInt32LE(pos),0x02014b50);
      zip[pos+5]=3;zip.writeUInt16LE(0o100755,pos+40);
    }
    assert.equal((await addr(fn)).CodeSha256,before[mode]);
    fresh();stage="update "+mode;
    await scf("UpdateFunctionCode",fn,{InstallDependency:"TRUE",ZipFile:zip.subarray(0,end+22).toString("base64")});
    return console.log(mode,"code accepted");
  }
  const verify=async()=>{
    assert(pa.CodeSha256!==before.pay&&ta.CodeSha256!==before.tick);
    const t=await cli("fn","detail",tick);
    assert(t.CodeInfo.trim()===packages.tick["index.js"].trim()&&f.Status==="Active"&&t.Status==="Active");
    const invoke=async event=>{
      const r=await cli("fn","invoke",tick,"-d",JSON.stringify(event));
      return typeof r.RetMsg==="string"?JSON.parse(r.RetMsg):r.RetMsg;
    };
    stage="tick";
    assert.deepEqual(await invoke({}),{denied:true});
    assert.deepEqual(await invoke({Type:"Timer",TriggerName:name}),{state:"idle",locked:true});
    stage="pay";
    const http=async data=>cli("fn","invoke",pay,"-X","POST","-d",JSON.stringify(data));
    const status=await http({_action:"p5_locked_status"});
    assert.deepEqual(typeof status.body==="string"?JSON.parse(status.body):status.body,
      {code:"P5_LOCKED",order:false,refund:false,query:false});
    assert.equal((await http({_action:"wxpay_order"})).status,403);
    assert.equal((await http({_action:"wxpay_refund"})).status,403);
    assert.equal((await http({_action:"p5_notice",body:"e30=",headers:{}})).status,500);
    console.log("locked; invalid input rejected; recovery read confirmed");
  };
  if(mode==="verify")return verify();
  if(mode==="notice"){
    assert(!exists&&!routes.length&&!acl[notice]);
    await verify();
    const root=await check("notice");
    assert.equal(await readFile(dir+"/cloudbaserc.json","utf8"),config);
    assert.deepEqual(await rules(),prior);
    stage="restrict relay";fresh();
    const restricted={...prior,[notice]:{invoke:false}};
    await api("ModifySecurityRule",{ResourceType:"FUNCTION",AclTag:"CUSTOM",Rule:JSON.stringify(restricted)});
    assert.deepEqual(await rules(),restricted);
    stage="deploy relay";
    await cli("fn","deploy",notice,"--httpFn","--dir",root,"--runtime","Nodejs20.19","--install-dependency","true");
    return console.log("relay deployed");
  }
  assert(exists&&acl[notice]?.invoke===false);
  assert.equal(pa.CodeSha256,"126ebdaef947a4c8fa0035ac45a5690a3563b6b685a25978716550084e48aeb5");
  assert.equal(ta.CodeSha256,"541e0a73fcbd77896b551017b8e320c9af03e1429a1eba270b334d3c9b6234e4");
  const relay=await cli("fn","detail",notice);
  assert(relay.Type==="HTTP"&&relay.Status==="Active"&&!relay.Triggers?.length);
  if(mode==="route"){
    stage="relay checks";
    assert.equal((await addr(notice)).CodeSha256,"ac1459bd2a7dcde5f3e2962eaf8032de66981bf86eea32c5cf45f0017ff2eaf4");
    assert(!routes.length);
    const denied=await cli("fn","invoke",notice,"-X","POST","-d",JSON.stringify({_action:"wxpay_order"}));
    assert.equal(denied.status,400);
    const args=["gateway","route","add","--path",path,"--target","function:"+notice,"--path-transmission"];
    const dry=await cli(...args,"--dry-run");
    assert.equal(dry.domain,domain);
    const [route]=dry.routes;
    assert(dry.routes.length===1&&route.Path===path&&route.UpstreamResourceName===notice&&
      route.UpstreamResourceType==="WEB_SCF"&&route.EnablePathTransmission===true);
    stage="notify HTTPS";fresh();
    await cli(...args,"--yes");
    return console.log("HTTPS route accepted");
  }
  if(mode==="schedule"){
    const t=await cli("fn","detail",tick);
    assert(t.CodeInfo.trim()===packages.tick["index.js"].trim()&&!t.Triggers.some(x=>x.TriggerName===name));
    stage="single timer";fresh();
    const at=Math.ceil((Date.now()+45000)/60000)*60000;
    const d=new Date(at+28800000);
    const cron=[0,d.getUTCMinutes(),d.getUTCHours(),d.getUTCDate(),d.getUTCMonth()+1,"*",d.getUTCFullYear()].join(" ");
    await scf("CreateTrigger",tick,{Type:"timer",TriggerName:name,TriggerDesc:cron,Enable:"OPEN"});
    return console.log("one check Beijing",d.toISOString().slice(11,19));
  }
  throw Error("mode");
}
run().catch(e=>{
  console.error(stage,["ENOENT","EEXIST","ERR_ASSERTION","ETIMEDOUT","ENAMETOOLONG"].includes(e.code)?e.code:"unconfirmed",
    e.stack?.match(/notice_live\.mjs:(\d+)/)?.[1]??"");
  process.exitCode=1;
});
