// One deployment, never re-run a completed mutation. Owner confirms payment on-device only.
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdir,readFile,readdir,writeFile} from "node:fs/promises";
import {resolve,join,dirname} from "node:path";
import {randomBytes,createHash,createPublicKey} from "node:crypto";
import {settings} from "./shelf_private.mjs";
import {path} from "./checkout_p5_notice.mjs";
const exec=promisify(execFile),mode=process.argv[2];
const dir=resolve("outputs/checkout_p5_prepay02"),table="checkout_p5_wechat_notice01";
const pay="petstar-pay-2zyv7xbn-demo-scfweb",tick="checkoutP5WechatRecovery",notice="checkoutP5WechatNotice";
const order="checkoutP5WechatOrder",name="P5OwnerPrepay02";
const before={pay:"b4626fcf75b52577ae184b5bc866449856c27fe667f0901481bd796a1d281f07",
  tick:"7ac32cb6872e5aa98be32d1d953f859ac488e7be6b4827fb4ab0f51312f8313d",
  order:"5944edbdc65d03a24bb525c91f65506c9f10a2c17d0f6a783216f338b89ccfb9",
  notice:"ac1459bd2a7dcde5f3e2962eaf8032de66981bf86eea32c5cf45f0017ff2eaf4"};
import {preview} from "./checkout_p5_prepay_phone.mjs";
import {tmpdir} from "node:os";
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
  const location=join(bin,"../@cloudbase/cli");
  assert.equal(JSON.parse(await readFile(join(location,"package.json"))).version,"3.10.1");
  const exe=join(location,"bin/tcb");
  async function cli(...args){
    let largeBody;
    if(args[2]==="UpdateFunctionCode"){largeBody=args[4];args[4]="-";}
    const opts={windowsHide:true,maxBuffer:8*1024*1024,timeout:155000,cwd:args[1]==="deploy"?dir:undefined};
    // ZIP bodies exceed the Windows command-line limit. Keep the package in
    // memory and supply the CLI's JSON argument through the child input pipe.
    const runner='const path=process.argv[1];process.argv[process.argv.indexOf("--body")+1]=require("node:fs").readFileSync(0,"utf8");require(path)';
    const task=exec(process.execPath,[...(largeBody?["-e",runner]:[]),exe,...args,"--env-id",env,"--json"],opts);
    if(largeBody)task.child.stdin.end(largeBody);
    const r=JSON.parse((await task).stdout),d=r.data?.Response??r.data??r.Response??r;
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
  stage="scope";
  assert(acl[notice]?.invoke===false&&!acl[order]&&acl["*"]?.invoke==="auth != null && auth.loginType != 'ANONYMOUS'");
  const route=routes[0];
  assert(routes.length===1&&route.Path===path&&route.domain===domain&&route.Enable&&route.EnablePathTransmission&&
    route.UpstreamResourceType==="WEB_SCF"&&route.UpstreamResourceName===notice);
  const [na,tag,docs]=await Promise.all([addr(notice),access(),db({find:table,filter:{},limit:4},"QUERY")]);
  assert(na.CodeSha256===before.notice&&tag==="ADMINONLY");
  const num=v=>Number(v?.$numberDouble??v?.$numberInt??v?.$numberLong??v);
  const old=(await readFile(resolve("outputs/checkout_p5_notice/scope.json"),"utf8"));
  const prior=docs.find(x=>x._id===JSON.parse(old).orderId);
  assert(prior&&prior.openid===owner&&prior.status==="pending"&&!prior.attempted&&num(prior.rev)===0&&num(prior.until)<Date.now());
  const exists=list.Functions.some(x=>x.FunctionName===order);
  const key=createPublicKey(vars.wxPayPublicKey.replaceAll("\\n","\n"));
  assert(key.asymmetricKeyType==="rsa"&&key.asymmetricKeyDetails.modulusLength===2048&&/^PUB_KEY_ID_\w+$/.test(vars.wxPayPublicKeyId));
  const publicKey=key.export({type:"spki",format:"pem"});
  const previousOrder=JSON.parse(await readFile(resolve("outputs/checkout_p5_prepay01/scope.json"),"utf8"));
  const expired=docs.find(x=>x._id===previousOrder.orderId);
  assert(expired&&expired.released===false&&!expired.attempted&&expired.status==="pending"&&num(expired.until)<Date.now());
  const oa=await addr(order);
  const initial=()=>assert(exists&&oa.CodeSha256===before.order&&pa.CodeSha256===before.pay&&ta.CodeSha256===before.tick&&docs.length===2);
  if(mode==="prepare"){
    initial();
    await mkdir(dir);
    await save("scope.json",JSON.stringify({created:Date.now(),orderId:randomBytes(16).toString("hex"),previous:digest(acl)}));
  }
  const {created,orderId,previous}=await json("scope.json");
  assert(previous===digest(acl)&&/^[a-f0-9]{32}$/.test(orderId)&&orderId!==prior._id);
  const until=created+16*60000,queryUntil=until+3600000;
  const fresh=()=>assert(Date.now()>=created&&Date.now()<until-65000);
  const policy={env,appid,owner,orderId,mchid:vars.merchantId,batch:orderId,until,queryUntil,
    payFunction:pay,prepay:true,routesVerified:true,paymentNotifyUrl:"https://"+domain+path};
  assert(/^https:\/\/[a-z0-9-]+-\d+\.[a-z0-9-]+\.app\.tcloudbase\.com\/p5\/wechat\/notify$/.test(policy.paymentNotifyUrl));
  const fixed=JSON.stringify({policy,collectionName:table,triggerName:name});
  const publicOptions='const options='+fixed+';options.platformKey={serial:'+JSON.stringify(vars.wxPayPublicKeyId)+
    ',publicKey:require("node:crypto").createPublicKey('+JSON.stringify(publicKey)+')};';
  const tickPkg=await readFile(resolve("outputs/checkout_p5_restricted/tick/package.json"),"utf8");
  const deps=JSON.parse(tickPkg).dependencies;
  assert(deps["wx-server-sdk"]==="3.0.1"&&deps["@cloudbase/js-sdk"]==="3.11.4");
  const core={"shelf_caller.cjs":await source("shelf_caller.cjs")};
  for(const p of ["cloudbase_pay","wechat","connector","binding","gateway","gateway_store","reconcile","pay_common","prepay","refund"]){
    const k="checkout_p5_"+p+".mjs";core[k]=await source(k);
  }
  const boot="#!/bin/bash\nexec /var/lang/node20/bin/node index.js\n";
  const packages={
    pay:{...core,scf_bootstrap:boot,"package.json":JSON.stringify({name:"p5prepayprivate",private:true,
      dependencies:{"wechatpay-node-v3":"2.2.1","wx-server-sdk":"3.0.1",sax:"1.8.1"},overrides:{sax:"1.8.1"}}),
      "checkout_p5_restricted.mjs":await source("checkout_p5_restricted.mjs"),
      "index.js":'Promise.all([import("./checkout_p5_restricted.mjs"),import("./checkout_p5_cloudbase_pay.mjs")]).then(([web,orders])=>web.listen(process.env,require("wechatpay-node-v3"),scope=>orders.wechatNoticeTarget({...'+fixed+',allowOrder:()=>true},scope))).catch(()=>process.exit(1));\n'},
    tick:{...core,"package.json":tickPkg,
      "index.js":publicOptions+'exports.main=async event=>{try{const m=await import("./checkout_p5_cloudbase_pay.mjs");return await m.wechatRecoveryHandler(options)(event);}catch{return {unconfirmed:true};}};\n'},
    order:{...core,"package.json":tickPkg.replace("p5wechatrecovery","p5wechatorder"),
      "index.js":publicOptions+'exports.main=async(event,context)=>{try{const m=await import("./checkout_p5_cloudbase_pay.mjs");return await m.wechatOrderHandler({...options,allowOrder:()=>true})(event,context);}catch{return {denied:true};}};\n'}
  };
  const config=JSON.stringify({envId:env,functionRoot:".",functions:[{name:order,runtime:"Nodejs20.19",timeout:12}]});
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
  stage="lock";
  if(mode==="seed"){
    initial();fresh();
    await db({insert:table,documents:[{_id:orderId,batch:orderId,out_trade_no:orderId,appid,mchid:policy.mchid,
      openid:owner,until,queryUntil,rev:0,status:"pending",released:false,launchGrant:null,due:1,currency:"CNY"}]},"INSERT");
    return console.log("insert accepted; verify before deploying");
  }
  const row=docs.find(x=>x._id===orderId);
  assert(docs.length===3&&row&&row.batch===orderId&&row.out_trade_no===orderId&&row.appid===appid&&row.mchid===policy.mchid&&
    num(row.until)===until&&num(row.queryUntil)===queryUntil&&num(row.rev)===0&&row.openid===owner&&row.released===false&&
    row.launchGrant===null&&row.status==="pending"&&!row.attempted&&!row.transaction_id&&!row.refund&&num(row.due)===1&&row.currency==="CNY");
  console.log("original intact; admin-only CNY 0.01, unreleased, unattempted",new Date(until+28800000).toISOString().slice(0,19));
  if(mode==="inspect")return console.log(list.Functions.filter(x=>[pay,tick,order].includes(x.FunctionName)).map(x=>x.Status),
    pa.CodeSha256!==before.pay,ta.CodeSha256!==before.tick,exists);
  if(["pay","tick","order"].includes(mode)){
    const fn={pay,tick,order}[mode];
    assert(exists);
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
  stage="verify versions";
  const t=await cli("fn","detail",tick);
  assert(pa.CodeSha256!==before.pay&&ta.CodeSha256!==before.tick&&f.Status==="Active"&&t.Status==="Active");
  assert(t.CodeInfo.trim()===packages.tick["index.js"].trim());
  const invoke=async(fn,data)=>{
    const r=await cli("fn","invoke",fn,"-d",JSON.stringify(data));
    return typeof r.RetMsg==="string"?JSON.parse(r.RetMsg):r.RetMsg;
  };
  assert(exists&&oa.CodeSha256!==before.order);
  const o=await cli("fn","detail",order);
  assert(o.Status==="Active"&&o.Type==="Event"&&o.CodeInfo.trim()===packages.order["index.js"].trim());
  if(mode==="verify"){
    stage="non-transactional checks";
    const http=data=>cli("fn","invoke",pay,"-X","POST","-d",JSON.stringify(data));
    const [idle,denied,start,refund,noticeCheck]=await Promise.all([
      invoke(tick,{Type:"Timer",TriggerName:name}),invoke(order,{op:"status",orderId}),
      http({_action:"wxpay_order"}),http({_action:"wxpay_refund"}),http({_action:"p5_notice",body:"e30=",headers:{}})]);
    assert.deepEqual(idle,{state:"idle"});
    assert.deepEqual(denied,{denied:true});
    assert(start.status===403&&refund.status===403&&noticeCheck.status===500);
    await save("verified.json",JSON.stringify({pay:pa.CodeSha256,tick:ta.CodeSha256,order:(await addr(order)).CodeSha256}));
    return console.log("verified idle, denied identity, no direct order/refund, invalid notice rejected");
  }
  if(mode==="release"){
    stage="release";
    assert.deepEqual(await json("verified.json"),{pay:pa.CodeSha256,tick:ta.CodeSha256,order:oa.CodeSha256});
    fresh();
    assert(Date.now()>=until-900000);
    const q={_id:orderId,batch:orderId,out_trade_no:orderId,appid,mchid:policy.mchid,openid:owner,until,queryUntil,
      due:1,currency:"CNY",status:"pending",rev:0,released:false,launchGrant:null,attempted:{$exists:false}};
    await db({update:table,updates:[{q,u:{$set:{released:true}},multi:false,upsert:false}]},"UPDATE");
    const [saved]=await db({find:table,filter:{_id:orderId},limit:1},"QUERY");
    assert.deepEqual(saved,{...row,released:true});
    return console.log("one owner order released; no attempt");
  }
  if(mode==="preview"){
    stage="preview";
    assert.deepEqual(await json("verified.json"),{pay:pa.CodeSha256,tick:ta.CodeSha256,order:(await addr(order)).CodeSha256});
    fresh();
    await preview({dir,appid,env,orderId,until:new Date(until+28800000).toISOString().slice(0,19).replace("T"," ")});
    const file=join(tmpdir(),"p5-owner-"+randomBytes(6).toString("hex")+".png");
    assert(/^[A-Za-z0-9_:.\\/-]+$/.test(file));
    await exec("cmd.exe",["/d","/c","D:\\Tencent\\微信web开发者工具\\cli.bat preview --project "+dir+"/phone --qr-format image --qr-output "+file],
      {windowsHide:true,timeout:150000});
    // WeChat DevTools may return a JPEG even for a .png output path.
    const image=await readFile(file);
    assert(image.length>500);
    if(image.readUInt32BE(0)===0x89504e47)return console.log(file);
    assert(image.readUInt16BE(0)===0xffd8&&image.readUInt16BE(image.length-2)===0xffd9);
    const jpg=file.slice(0,-4)+".jpg";
    await writeFile(jpg,image,{flag:"wx",mode:0o600});
    return console.log(jpg);
  }
  throw Error("mode");
}
run().catch(e=>{
  console.error(stage,["ENOENT","EEXIST","ERR_ASSERTION","ETIMEDOUT","ENAMETOOLONG"].includes(e.code)?e.code:"unconfirmed",
    e.stack?.match(/prepay_live\.mjs:(\d+)/)?.[1]??"");
  process.exitCode=1;
});
