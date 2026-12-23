// Single-use CloudBase call trial. Both functions have the same hard stop.
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdir,readFile,writeFile,readdir} from "node:fs/promises";
import {resolve,dirname,join} from "node:path";
import {createHash} from "node:crypto";
import {randomBytes} from "node:crypto";
import {settings} from "./shelf_private.mjs";
import {preview} from "./checkout_p5_recovery_phone.mjs";

const six=process.argv[2]?.startsWith("connector06:");
const mode=six?process.argv[2].slice("connector06:".length):process.argv[2];
const order=six?"checkoutP5ConnectorOrder06":"checkoutP5RecoveryOrder05";
const pay=six?"checkoutP5ConnectorTick06":"checkoutP5RecoveryTick05";
const mock="checkoutP5ConnectorMock06";
const table=six?"checkout_p5_connector06":"checkout_p5_recovery05",dir=resolve("outputs/"+table);
const limits=six?{[order]:15,[pay]:20,[mock]:8}:{[order]:12,[pay]:12};
const restricted=six?[pay,mock]:[pay];
const save=(path,body)=>writeFile(path,body,{flag:"wx",mode:0o600});
const exec=promisify(execFile);
const json=async path=>JSON.parse(await readFile(path,"utf8"));
const digest=rules=>createHash("sha256").update(JSON.stringify(rules,Object.keys(rules).concat("invoke").sort())).digest("hex");
const beijing=ms=>new Date(ms+28800000).toISOString().slice(0,19).replace("T"," ");
let stage="preflight";

async function run(){
  assert(["preflight","deploy","verify","preview","audit","schedule"].includes(mode));
  const {env,appid,member:owner}=await settings();
  assert(/^[a-f0-9]{64}$/.test(owner)&&/^wx[a-f0-9]{16}$/.test(appid));
  assert(/^xingban-pet-[a-z0-9]{17}$/.test(env));
  const deployment=JSON.stringify({envId:env,functionRoot:".",
    functions:Object.entries(limits).map(([name,timeout])=>({name,timeout,runtime:"Nodejs20.19",handler:"index.main"}))});
  const local=await exec("cmd.exe",["/d","/c","npm.cmd exec --offline --yes --package=@cloudbase/cli@3.10.1 -- where.exe tcb"],
    {windowsHide:true,timeout:30000});
  const cache=resolve(process.env.LOCALAPPDATA,"npm-cache","_npx").toLowerCase();
  const bin=local.stdout.split(/\r?\n/).map(p=>dirname(p)).find(p=>p.toLowerCase().startsWith(cache+"\\")&&
    /^[a-z0-9]{16}\\node_modules\\\.bin$/i.test(p.slice(cache.length+1)));
  assert(bin);
  const cli=join(bin,"../@cloudbase/cli");
  assert.equal((await json(join(cli,"package.json"))).version,"3.10.1");
  async function tcb(...args){
    const deploy=args[0]==="fn"&&args[1]==="deploy";
    if(deploy){
      assert(mode==="deploy"&&Object.hasOwn(limits,args[2]));
      assert.equal(await readFile(dir+"/cloudbaserc.json","utf8"),deployment);
    }
    const {stdout}=await exec(process.execPath,[join(cli,"bin/tcb"),...args,"--env-id",env,"--json"],
      {cwd:deploy?dir:undefined,windowsHide:true,timeout:180000,maxBuffer:8*1024*1024});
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
    const r=await tcb("fn","list","--limit","50");
    assert.equal(r.TotalCount,r.Functions.length);
    return r.Functions.map(f=>f.FunctionName);
  }
  const routes=async()=>assert.deepEqual(await tcb("gateway","route","list"),[]);
  async function db(command,type="COMMAND"){
    const data=[{TableName:table,CommandType:type,Command:JSON.stringify(command)}];
    return (await tcb("db","nosql","execute","--command",JSON.stringify(data))).results[0];
  }
  const databaseAccess=async()=> (await tcb("api","tcb","DescribeDatabaseACL","--body",
    JSON.stringify({EnvId:env,CollectionName:table}))).AclTag;
  const num=x=>Number(x?.$numberDouble??x?.$numberInt??x?.$numberLong??x);
  const files={"package.json":JSON.stringify({name:"p5recovery",main:"index.js",private:true,
    dependencies:{"wx-server-sdk":"3.0.1",sax:"1.8.1"},overrides:{sax:"1.8.1"}})};
  const entry=six?"checkout_p5_connector_trial.cjs":"checkout_p5_recovery.cjs";
  for(const file of [entry,...(six?["checkout_p5_connector.mjs","checkout_p5_binding.mjs"]:[]),
      "shelf_caller.cjs","checkout_p5_gateway.mjs",
      "checkout_p5_reconcile.mjs","checkout_p5_gateway_store.mjs"])
    files[file===entry?"index.js":file]=await readFile(new URL(file,import.meta.url),"utf8");
  stage="inventory";
  const [rules,names]=await Promise.all([acl(),list(),routes()]);
  if(mode==="deploy"||mode==="preflight"){
    assert(Object.keys(limits).every(n=>!names.includes(n)&&!Object.hasOwn(rules,n)));
    assert.deepEqual(await db({listCollections:1,filter:{name:table},nameOnly:true}),[]);
    console.log("new names available; rules and routes checked");
    if(mode==="preflight")return;
    await mkdir(dir);
    await save(dir+"/cloudbaserc.json",deployment);
    await save(dir+"/start.json",JSON.stringify({start:Date.now(),batch:randomBytes(16).toString("hex"),
      previous:digest(rules)}));
  }
  const {start,batch,previous}=await json(dir+"/start.json");
  const active=()=>assert(Number.isSafeInteger(start)&&Date.now()>=start&&Date.now()<start+7200000);
  active();
  assert(/^[a-f0-9]{32}$/.test(batch));
  console.log("Beijing",beijing(start),"to",beijing(start+7200000));
  const buyer=createHash("sha256").update(batch+":"+owner).digest("hex");
  const windows=new Map();
  for(let t=Math.ceil((start+1000)/60000)*60000;t<start+7200000-15000;t+=60000){
    const d=new Date(t+28800000);
    const key=[d.getUTCHours(),d.getUTCDate(),d.getUTCMonth()+1,"*",d.getUTCFullYear()].join(" ");
    if(!windows.has(key))windows.set(key,[]);
    windows.get(key).push(d.getUTCMinutes());
  }
  const timers=[...windows].map(([key,ms],i)=>({name:(six?"P5Tick06part":"P5Tick05part")+i,
    cron:"0 "+(ms.length===1?ms[0]:ms[0]+"-"+ms.at(-1))+" "+key}));
  const packages=[...(six?[["mock",mock]]:[]),["pay",pay],["order",order]];
  async function check(role,create=false){
    const folder=dir+"/"+role;
    const policy={role,start,batch,buyer,...(six?{appid}:{}),
      ...(role==="order"?{env,appid,owner}:role==="pay"?{names:timers.map(t=>t.name)}:{})};
    const contents={...files,"policy.json":JSON.stringify(policy)};
    if(create){
      await mkdir(folder);
      for(const [key,data] of Object.entries(contents))await save(folder+"/"+key,data);
    }
    const entries=await readdir(folder,{withFileTypes:true});
    assert(entries.every(e=>e.isFile()));
    assert.deepEqual(entries.map(e=>e.name).sort(),Object.keys(contents).sort());
    for(const [key,data] of Object.entries(contents))assert.equal(await readFile(folder+"/"+key,"utf8"),data);
  }
  const read=async()=> (await db({find:table,filter:{_id:batch},limit:1},"QUERY"))[0];
  async function isolation(){
    const [updated,access]=await Promise.all([acl(),databaseAccess(),routes()]);
    for(const name of restricted){
      assert.deepEqual(updated[name],{invoke:false});
      delete updated[name];
    }
    assert.equal(digest(updated),previous);
    assert.equal(access,"ADMINONLY");
    console.log("admin-only collection, private mock, other rules unchanged");
  }
  if(mode==="deploy"){
    for(const [role] of packages)await check(role,true);
    stage="create independent collection";
    active();
    assert.equal(num((await db({create:table}))[0].ok),1);
    if(await databaseAccess()!=="ADMINONLY"){
      active();
      await tcb("api","tcb","ModifyDatabaseACL","--body",
        JSON.stringify({EnvId:env,CollectionName:table,AclTag:"ADMINONLY"}));
    }
    assert.equal(await databaseAccess(),"ADMINONLY");
    stage="initialize empty record";
    active();
    await db({insert:table,documents:[
      {_id:batch,start,batch,rev:0,appid:six?appid:"fake-app",mchid:"fake-shop",openid:buyer,
        out_trade_no:batch,due:1,currency:"CNY",until:start+7200000,status:"pending"},
      {_id:"wire"+batch,batch,phase:0,...(six?{seq:0,challenge:"",expires:0}:{})}
    ]},"INSERT");
    const seeded=await read();
    assert(num(seeded.start)===start&&num(seeded.rev)===0&&seeded.status==="pending");
    stage="restrict new simulator";
    assert.equal(digest(rules),previous);
    const inventory=await list();
    assert(restricted.every(n=>!inventory.includes(n)));
    assert.deepEqual(await acl(),rules);
    active();
    await api("ModifySecurityRule",{AclTag:"CUSTOM",Rule:JSON.stringify({...rules,
      ...Object.fromEntries(restricted.map(n=>[n,{invoke:false}]))})});
    await isolation();
    for(const [role,name] of packages){
      stage="deploy "+role;
      await check(role);
      assert(!(await list()).includes(name));
      active();
      await tcb("fn","deploy",name,"--dir",dir+"/"+role,"--runtime","Nodejs20.19","--install-dependency","true");
      console.log(role,"deployment returned");
    }
    return;
  }
  stage="readback";
  await isolation();
  const clean=s=>s.replaceAll("\r","").trim();
  async function current(name){
    const f=await tcb("fn","detail",name);
    assert(f.Type==="Event"&&f.Handler==="index.main"&&f.Runtime==="Nodejs20.19"&&
      f.Status==="Active"&&(name===pay||f.Triggers?.length===0)&&f.Timeout===limits[name]);
    if(name===pay){
      const existing=f.Triggers??[];
      assert(existing.every(x=>timers.some(t=>t.name===x.TriggerName&&x.Type.toLowerCase()==="timer"&&x.TriggerDesc.includes(t.cron))));
      if(mode==="schedule"){
        assert.equal(clean(f.CodeInfo),clean(files["index.js"]));
        for(const t of timers){
          if(existing.some(x=>x.TriggerName===t.name))continue;
          active();
          stage="timer "+t.name;
          await tcb("api","scf","CreateTrigger","--body",JSON.stringify({Namespace:env,
            FunctionName:pay,Type:"timer",TriggerName:t.name,TriggerDesc:t.cron,Enable:"OPEN"}));
        }
      }else assert.equal(existing.length,timers.length);
    }
    return clean(f.CodeInfo);
  }
  assert.equal(await readFile(dir+"/cloudbaserc.json","utf8"),deployment);
  const row=await read();
  assert(num(row.start)===start);
  assert(row.openid===buyer&&num(row.due)===1);
  await Promise.all(packages.map(async ([role,name])=>{
    await check(role);
    assert.equal(await current(name),clean(files["index.js"]));
  }));
  if(mode==="schedule")return console.log("window timers created");
  console.log("entry and timers verified",row.status==="paid",row.refund?.status==="refunded");
  if(mode==="audit"){
    const wire=(await db({find:table,filter:{_id:"wire"+batch},limit:1},"QUERY"))[0];
    const tx=createHash("sha256").update("test"+batch).digest("hex").slice(0,32);
    if(six)assert(num(wire.seq)>=4&&wire.challenge===""&&wire.verifiedPayment&&wire.verifiedRefund);
    assert(num(wire.phase)===2&&row.status==="paid"&&row.transaction_id===tx&&!row.review&&
      row.refund.status==="refunded"&&row.refund.transaction_id===tx&&num(row.refund.amount)===1&&
      row.refund.refund_id==="R"+tx.slice(1)&&row.next===null);
    return console.log("verified simulated payment and full refund");
  }
  if(mode==="verify"){
    await Promise.all(packages.map(async ([role,name])=>{
      active();
      const res=await tcb("fn","invoke",name,"-d",JSON.stringify({batch,op:"status"}));
      assert(res.InvokeResult===0&&!res.ErrMsg);
      assert.deepEqual(typeof res.RetMsg==="string"?JSON.parse(res.RetMsg):res.RetMsg,{denied:true});
    }));
    assert(num((await read()).rev)===num(row.rev));
    active();
    await save(dir+"/verified.json",JSON.stringify({start,at:Date.now()}));
    return console.log("unauthenticated input denied, no state change");
  }
  assert.equal((await json(dir+"/verified.json")).start,start);
  active();
  await preview({dir,appid,env,batch,start,order,until:beijing(start+7200000),version:six?"06":"05"});
}
run().catch(e=>{
  console.error(stage,["ERR_ASSERTION","ENOENT","EEXIST"].includes(e.code)?e.code:"unavailable");
  process.exitCode=1;
});


