import {cartBundle} from "./checkout_p5_cart_bundle.mjs";
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdir,readFile,readdir,writeFile} from "node:fs/promises";
import {resolve,join,dirname} from "node:path";
import {generateKeyPairSync,sign,createHash,createPublicKey} from "node:crypto";
import {settings} from "./shelf_private.mjs";
import {path} from "./checkout_p5_notice.mjs";
const exec=promisify(execFile),mode=process.argv[2];
const dir=resolve("outputs/checkout_p5_centmall01"),table="checkout_p5_cart_centmall01";
const pay="petstar-pay-2zyv7xbn-demo-scfweb",tick="checkoutP5CartTick01",notice="checkoutP5WechatNotice";
const order="checkoutP5CartOrder";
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
    const opts={windowsHide:true,maxBuffer:8*1024*1024,timeout:155000};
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

  assert.fail("本批已部署，禁止重开、重置或重建触发器");
  const prev=async k=>JSON.parse(await readFile("outputs/checkout_p5_cart_live02/"+k+".json","utf8"));
  const before={pay:(await prev("bound")).version,order:(await prev("order")).version,timer:(await prev("timer")).version};
  const old=await prev("state");
  const p=JSON.parse(await readFile("outputs/checkout_p4_live02/server/functions/checkoutP4PickTrial/policy.json","utf8"));
  assert(p.env===env&&p.appid===appid&&p.owner===owner&&/^[a-f0-9]{64}$/.test(p.guest)&&/^[a-f0-9]{32}$/.test(p.identityBatch));
  const catalog=JSON.parse(await readFile("outputs/checkout_p5_mall01/server/checkoutP5MallTrial/catalog.json","utf8"));
  catalog.rows=catalog.rows.filter(x=>x.code==="9002"&&x.discountPrice===49);
  assert.equal(catalog.rows.length,1);
  const names={pay,order,timer:tick};
  const [acl,routes,f,...vs]=await Promise.all([rules(),cli("gateway","route","list"),cli("fn","detail",pay),...Object.values(names).map(addr)]);
  assert(acl[pay].invoke===false&&acl[tick].invoke===false&&!acl[order]&&acl[notice].invoke===false);
  const [r]=routes;
  assert(routes.length===1&&r.Enable&&r.Path===path&&r.UpstreamResourceName===notice&&r.domain.startsWith(env+"-"));
  const mchid=f.Environment.Variables.find(v=>v.Key==="merchantId").Value;
  const url="https://"+r.domain+path;
  assert(old.acl===digest(acl)&&old.url===url&&old.owner===owner&&old.mchid===mchid);
  const live=Object.fromEntries(Object.keys(names).map((k,i)=>[k,vs[i].CodeSha256]));
  if(mode==="init"||mode==="check"){
    assert.deepEqual(live,before);
    assert.deepEqual(await db({listCollections:1,filter:{name:table},nameOnly:true}),[]);
    if(mode==="check")return console.log("preflight ok");
    const {integratedPhone}=await import("./checkout_p5_cart_phone.mjs");
    const files=await integratedPhone({appid,env});
    await mkdir(dir);
    for(let [k,v] of files){
      if(k==="mini/checkout_p5_cashier.js")v=v.slice(v.indexOf("exports.cashier=function"));
      if(k==="mini/desk.js")v=v.slice(0,v.indexOf("if(!initialized)"))+'throw Error("本次不开放代选");};';
      if(k==="mini/pages/workbench.wxml")v=v.replace('<button bindtap="pick">代客选货</button>',"");
      if(k==="mini/app.json"){const a=JSON.parse(v);a.window.navigationBarTitleText="一分实付 · 不交付";v=JSON.stringify(a);}
      if(k.endsWith(".js")||k.endsWith(".wxml")){
        v=String(v).replaceAll("p4:cloud-demo","centmall01:real").replaceAll("到店自提 · 北京时间","一分实付验收 · 不交付实物")
          .replaceAll("宠速星 · 店主工作台","一分实付验收 · 店主工作台");
        if(k.endsWith(".js")){new Function(v);assert(!/checkoutP4PickTrial|checkoutP5WechatOrder/.test(v));}
      }
      if(k.endsWith(".wxml"))for(const [a,b] of Object.entries({"验收模拟 · 全店通用 · 不支持真实支付或核销":"真实支付 ¥0.01 · 仅限 9002 两袋 · 不交付实物","仅本次双微信验收 · 模拟商品 · 不会扣款":"双微信验收 · 实付 ¥0.01 · 不交付实物","双微信验收 · 仅模拟付款 · 不扣款":"本次不开放代选 · 商城为真实支付","模拟领券":"领取验收券","模拟货架 · 非店内实价":"验收货架 · 仅 9002 两袋实付 ¥0.01","仅限到店自提，不支持配送":"仅 9002 两袋 · 微信实付 ¥0.01 · 不交付实物"}))v=v.replaceAll(a,b);
      await mkdir(dirname(join(dir,"phone",k)),{recursive:true});
      await save("phone/"+k,v);
    }
    await save("state.json",JSON.stringify({start:Date.now(),acl:digest(acl),url,mchid,owner}));
  }
  const state=await json("state.json"),start=state.start;
  assert(state.acl===digest(acl)&&url===state.url&&mchid===state.mchid&&owner===state.owner);
  const active=()=>assert(Date.now()>=start&&Date.now()<start+6200000);
  active();
  const windows=new Map();
  for(let t=Math.ceil((start+1000)/60000)*60000;t<start+7170000;t+=60000){
    const d=new Date(t+28800000);
    const k=[d.getUTCHours(),d.getUTCDate(),d.getUTCMonth()+1,"*",d.getUTCFullYear()].join(" ");
    if(!windows.has(k))windows.set(k,[]);
    windows.get(k).push(d.getUTCMinutes());
  }
  const timers=[...windows].map(([k,ms],i)=>({name:"P5CentMall01Part"+i,
    cron:"0 "+(ms.length===1?ms[0]:ms[0]+"-"+ms.at(-1))+" "+k}));

  const bundle=await cartBundle(),host=await source("checkout_p5_cent_host.cjs");
  const packages={};
  for(const role of Object.keys(names)){
    const prefix=(role==="pay"?"private":role)+"/";
    const files=packages[role]={};
    for(const [k,value] of bundle)if(k.startsWith(prefix)&&!k.endsWith("/index.mjs"))
      files[k.slice(prefix.length)]=value;
    const policy={env,appid,owner,start,role:role==="pay"?"private":role,guest:p.guest,identityBatch:p.identityBatch,catalog,mchid,url,names:timers.map(t=>t.name)};
    files["host.cjs"]=host;
    files["index.js"]='const cloud=require("wx-server-sdk");cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});const h=require("./host.cjs"),p='+JSON.stringify(policy)+';'+
      (role==="pay"?'h.listen(p,cloud);':'exports.main=(e,c)=>h.run(p,e,c,cloud);');
    if(role==="pay"){
      files["checkout_p5_cart_relay.mjs"]=files["checkout_p5_cart_relay.mjs"].replace("/p5/cart/notify",path);
      for(const k of ["package.json","scf_bootstrap"])files[k]=await readFile("outputs/checkout_p5_refund01/pay/"+k,"utf8");
    }else files["package.json"]=await readFile("outputs/checkout_p5_restricted/tick/package.json","utf8");
    if(mode==="init")await mkdir(join(dir,role));
    for(const [k,data] of Object.entries(files)){
      if(mode==="init")await save(role+"/"+k,data);
      assert.equal(await readFile(join(dir,role,k),"utf8"),data);
    }
  }
  const key=Object.fromEntries(JSON.parse(bundle.get("manifest.json")).requiredAscendingIndex.map(k=>[k,1]));
  if(mode==="init"){
    stage="create";
    const result=await db({create:table});
    assert(Number(result[0].ok?.$numberDouble??result[0].ok?.$numberInt??result[0].ok)===1);
    if(await access()!=="ADMINONLY")await api("ModifyDatabaseACL",{CollectionName:table,AclTag:"ADMINONLY"});
  }
  assert(await access()==="ADMINONLY");
  if(mode==="init"){
    stage="index";
    await db({createIndexes:table,indexes:[{key,name:"cart_pending_due"}]});
    await db({createIndexes:table,indexes:[{name:"history",key:{kind:1,"value.appid":1,"value.mchid":1,"value.createdAt":-1}},
      {name:"buyer",key:{kind:1,"value.appid":1,"value.mchid":1,"value.openid":1,"value.createdAt":-1}}]});
    stage="seed";
    await db({insert:table,documents:[{_id:"single",used:false,returned:false}]},"INSERT");
  }
  const rows=await db({find:table,filter:{kind:{$ne:"handoff"}},limit:3},"QUERY");
  assert(rows.length===1&&rows[0]._id==="single"&&rows[0].used===false&&rows[0].returned===false);
  assert((await db({listIndexes:table,cursor:{}})).some(i=>i.name==="cart_pending_due"));
  console.log("ready until",new Date(start+7200000+28800000).toISOString().slice(0,19));
  if(mode==="verify"){
    for(const k of Object.keys(names))assert.equal(live[k],(await json(k+".json")).version);
    const invoke=async(fn,event)=>{
      const r=await cli("fn","invoke",fn,"-d",JSON.stringify(event));
      return typeof r.RetMsg==="string"?JSON.parse(r.RetMsg):r.RetMsg;
    };
    stage="probe";
    const [no,idle]=await Promise.all([invoke(order,{action:"preview",lines:[]}),invoke(tick,{Type:"Timer",TriggerName:timers[0].name})]);
    console.log({denied:no.denied,checked:idle.checked,phase:idle.phase,blocked:idle.denied,unavailable:idle.unavailable});
    assert(no.denied&&idle.checked===0&&idle.failed===0);
    stage="timers";
    const list=async()=>(await cli("fn","detail",tick)).Triggers;
    const existing=await list();
    for(const t of timers)if(!existing.some(x=>x.TriggerName===t.name))
      await scf("CreateTrigger",tick,{Type:"timer",TriggerName:t.name,TriggerDesc:t.cron,Enable:"OPEN"});
    const after=await list();
    assert(timers.every(t=>after.some(x=>x.TriggerName===t.name&&JSON.parse(x.TriggerDesc).cron===t.cron)));
    active();
    console.log("verified");
  }
  if(mode==="deploy"){
    for(const [part,fn] of Object.entries(names)){
      stage=part;
      const root=join(dir,part);
      if(live[part]!==before[part]){
        assert((await json(part+".json")).version===live[part]);continue;
      }
    const {stdout:zip}=await exec(join(process.env.SystemRoot,"System32","tar.exe"),
      ["-cf","-","--format","zip","-b","1","-C",root,...Object.keys(packages[part])],{encoding:"buffer",windowsHide:true});
    const end=zip.lastIndexOf(Buffer.from("504b0506","hex"));
    assert(end>0&&zip.readUInt16LE(end+10)===Object.keys(packages[part]).length);
    if(part==="pay"){
      const pos=zip.lastIndexOf("scf_bootstrap")-46;
      assert.equal(zip.readUInt32LE(pos),0x02014b50);
      zip[pos+5]=3;zip.writeUInt16LE(0o100755,pos+40);
    }
    assert.equal((await addr(fn)).CodeSha256,before[part]);
    active();stage="update "+part;
    await scf("UpdateFunctionCode",fn,{InstallDependency:"TRUE",ZipFile:zip.subarray(0,end+22).toString("base64")});
    for(let i=0;i<14;i++){
      await new Promise(r=>setTimeout(r,4500));
      const info=await cli("fn","detail",fn).catch(()=>null);
      if(info?.Status!=="Active")continue;
      const version=(await addr(fn)).CodeSha256;
      if(version===before[part])continue;
      if(part!=="pay")assert.equal(info.CodeInfo.trim(),packages[part]["index.js"].trim());
      await save(part+".json",JSON.stringify({version}));
      console.log(part,"active");break;
    }
    await json(part+".json");
  }
  }
}
run().catch(e=>{
  console.error(stage,["ENOENT","EEXIST","ERR_ASSERTION","ETIMEDOUT","ENAMETOOLONG"].includes(e.code)?e.code:"unconfirmed",
    e.stack?.match(/cent_live\.mjs:(\d+)/)?.[1]??"");
  process.exitCode=1;
});
