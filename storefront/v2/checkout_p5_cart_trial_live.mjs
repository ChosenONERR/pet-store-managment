// Single-use CloudBase call trial. All functions have the same hard stop.
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdir,readFile,writeFile,readdir} from "node:fs/promises";
import {resolve,dirname,join} from "node:path";
import {createHash} from "node:crypto";
import {cartBundle} from "./checkout_p5_cart_bundle.mjs";
import {settings} from "./shelf_private.mjs";

const exec=promisify(execFile);
const json=async path=>JSON.parse(await readFile(path,"utf8"));
let stage="settings";
async function checkReady(){
const {env,appid,member:owner}=await settings();
const table="checkout_p5_cart_trial01";
const mode=process.argv[2];
// This single-use deployment is complete. Retain the exact provisioning
// steps for audit, but never allow a restart, repair or new window here.
assert(["verify","audit"].includes(mode));
assert(/^[a-f0-9]{64}$/.test(owner)&&/^wx[a-f0-9]{16}$/.test(appid));
const dir=resolve("outputs/"+table);
const functions={private:"checkoutP5CartPrivate01",timer:"checkoutP5CartTick01",order:"checkoutP5CartOrder"};
const restricted=[functions.private,functions.timer];
const limits={[functions.private]:16,[functions.timer]:22,[functions.order]:22};
const deployment=JSON.stringify({envId:env,functionRoot:".",functions:Object.entries(limits)
  .map(([name,timeout])=>({name,timeout,runtime:"Nodejs20.19",handler:"index.main"}))});
const save=(path,data)=>writeFile(path,data,{flag:"wx",mode:0o600});
const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const stamp=rules=>digest(Object.entries(rules).sort());
const beijing=ms=>new Date(ms+28800000).toISOString().slice(0,19).replace("T"," ");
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
    const updating=args[2]==="UpdateFunctionCode";
    const body=updating?args[4]:null;
    if(updating){
      assert(mode==="repair"&&JSON.parse(body).FunctionName===functions.order);
      args[4]="-";
    }
    const runner='const path=process.argv[1];process.argv[process.argv.indexOf("--body")+1]=require("node:fs").readFileSync(0,"utf8");require(path)';
    const task=exec(process.execPath,[...(updating?["-e",runner]:[]),join(cli,"bin/tcb"),...args,"--env-id",env,"--json"],
      {cwd:deploy?dir:undefined,windowsHide:true,timeout:180000,maxBuffer:8*1024*1024});
    if(body)task.child.stdin.end(body);
    const {stdout}=await task;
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
  async function db(command,type="COMMAND"){
    const data=[{TableName:table,CommandType:type,Command:JSON.stringify(command)}];
    return (await tcb("db","nosql","execute","--command",JSON.stringify(data))).results[0];
  }
  const databaseAccess=async()=> (await tcb("api","tcb","DescribeDatabaseACL","--body",
    JSON.stringify({EnvId:env,CollectionName:table}))).AclTag;
  const num=x=>Number(x?.$numberDouble??x?.$numberInt??x?.$numberLong??x);

  stage="check isolated names, route and permissions";
  const [rules,names,routes]=await Promise.all([acl(),list(),tcb("gateway","route","list")]);
  assert.equal(routes.length,1);
  assert.equal(routes[0].Path,"/p5/wechat/notify");
  const bundle=await cartBundle();
  const indexName="cart_pending_due";
  const fields=JSON.parse(bundle.get("manifest.json")).requiredAscendingIndex;
  const key=Object.fromEntries(fields.map(k=>[k,1]));
  const revised=await readFile(new URL("checkout_p5_cart_trial.cjs",import.meta.url),"utf8");
  const code=await readFile(join(dir,"order/index.js"),"utf8");
  assert.equal(createHash("sha256").update(code).digest("hex"),"ff12e6860afe5a6808a3a0248e49e611c135d62bc98beb2ca00e32dacec2e4b0");
  const parts=role=>{
    const map={};
    for(const [name,body] of bundle)if(name.startsWith(role+"/")&&!name.endsWith("/index.mjs"))
      map[name.slice(role.length+1)]=body;
    for(const unused of ["checkout_p5_cart_backend.mjs","checkout_p5_cart_relay.mjs","checkout_p5_notice.mjs"])
      delete map[unused];
    return {...map,"index.js":code,"package.json":JSON.stringify({name:"cart-trial",private:true,main:"index.js",
      dependencies:{"wx-server-sdk":"3.0.1",sax:"1.8.1"},overrides:{sax:"1.8.1"}})};
  };
  const roles=Object.keys(functions);
  const source=digest(roles.map(parts));
  const fresh=()=>assert(Object.values(functions).every(n=>!names.includes(n)&&!Object.hasOwn(rules,n)));
  if(mode==="preflight"||mode==="init"){
    fresh();
    assert.deepEqual(await db({listCollections:1,filter:{name:table},nameOnly:true}),[]);
    if(mode==="preflight")return console.log("isolated names, owner, ACL and route verified");
    await mkdir(dir);
    await save(dir+"/cloudbaserc.json",deployment);
    await save(dir+"/start.json",JSON.stringify({start:Date.now(),prior:stamp(rules),route:digest(routes),source,
      scope:digest([appid,env,owner])}));
  }
  const state=await json(dir+"/start.json");
  const {start,prior}=state;
  const active=()=>assert(Number.isSafeInteger(start)&&Date.now()>=start&&Date.now()<start+7170000);
  active();
  console.log("Beijing",beijing(start),"to",beijing(start+7200000));
  assert.equal(digest([appid,env,owner]),state.scope);
  assert.equal(source,state.source);
  assert.equal(digest(routes),state.route);
  assert.equal(await readFile(dir+"/cloudbaserc.json","utf8"),deployment);
  const windows=new Map();
  for(let t=Math.ceil((start+1000)/60000)*60000;t<start+7170000;t+=60000){
    const d=new Date(t+28800000);
    const k=[d.getUTCHours(),d.getUTCDate(),d.getUTCMonth()+1,"*",d.getUTCFullYear()].join(" ");
    if(!windows.has(k))windows.set(k,[]);
    windows.get(k).push(d.getUTCMinutes());
  }
  const timers=[...windows].map(([k,ms],i)=>({name:"P5Cart01Part"+i,
    cron:"0 "+(ms.length===1?ms[0]:ms[0]+"-"+ms.at(-1))+" "+k}));
  const version=5;
  const previous=await readFile(join(dir,"private_v"+(version-1),"index.js"),"utf8");
  assert.equal(createHash("sha256").update(previous).digest("hex"),"6baf189e8df2430d2512002d7d8c80a0f1af2a48a193cb68ac1ce3583e289f5f");
  async function check(role,create=false,revision=1){
    const folder=join(dir,role+(revision>1?"_v"+revision:""));
    const policy={role,env,appid,owner,start,...(role==="timer"?{names:timers.map(t=>t.name)}:{})};
    const files={...parts(role),"policy.json":JSON.stringify(policy)};
    if(revision>1)files["index.js"]=revision===version?revised:previous;
    if(create){
      await mkdir(folder);
      for(const [key,body] of Object.entries(files))await save(join(folder,key),body);
    }
    const items=await readdir(folder,{withFileTypes:true});
    assert(items.every(e=>e.isFile()));
    assert.deepEqual(items.map(e=>e.name).sort(),Object.keys(files).sort());
    for(const [key,body] of Object.entries(files))assert((await readFile(join(folder,key),"utf8"))===body);
    return {folder,names:Object.keys(files)};
  }
  if(mode==="init"){
    for(const role of roles)await check(role,true);
    stage="create collection";
    active();
    assert.equal(num((await db({create:table}))[0].ok),1);
    stage="collection ACL";
    if(await databaseAccess()!=="ADMINONLY"){
      active();
      await tcb("api","tcb","ModifyDatabaseACL","--body",
        JSON.stringify({EnvId:env,CollectionName:table,AclTag:"ADMINONLY"}));
    }
  }
  stage="check collection";
  assert.equal(await databaseAccess(),"ADMINONLY");
  const indexes=()=>db({listIndexes:table,cursor:{}});
  if(mode==="init"||mode==="index"){
    fresh();
    assert.equal(stamp(rules),prior);
    stage="create index";
    const before=await indexes();
    if(!before.some(i=>i.name===indexName)){
      active();
      await db({createIndexes:table,indexes:[{key,name:indexName}]});
    }
  }
  stage="read index";
  const index=(await indexes()).find(i=>i.name===indexName);
  assert(index&&Object.keys(index.key).join()===fields.join()&&Object.values(index.key).every(v=>num(v)===1));
  if(mode==="init"||mode==="index")return console.log("admin-only collection and compound index verified");
  if(mode==="restrict"){
    fresh();
    assert.equal(stamp(rules),prior);
    assert.deepEqual(await acl(),rules);
    active();
    stage="restrict private and timer";
    await api("ModifySecurityRule",{AclTag:"CUSTOM",Rule:JSON.stringify({...rules,
      ...Object.fromEntries(restricted.map(n=>[n,{invoke:false}]))})});
  }
  stage="verify unchanged rules";
  const updated=await acl();
  for(const name of restricted){
    assert.deepEqual(updated[name],{invoke:false});
    delete updated[name];
  }
  assert.equal(stamp(updated),prior);
  if(mode==="restrict")return console.log("only two new private names restricted");
  const details=async (role,expected=code)=>{
    const name=functions[role];
    const f=await tcb("fn","detail",name);
    assert(f.Type==="Event"&&f.Handler==="index.main"&&f.Runtime==="Nodejs20.19"&&
      f.Status==="Active"&&f.Timeout===limits[name]);
    assert(f.CodeInfo.replaceAll("\r","").trim()===expected.replaceAll("\r","").trim());
    const existing=f.Triggers??[];
    if(role!=="timer")assert.equal(existing.length,0);
    else{
      assert(existing.every(x=>timers.some(t=>t.name===x.TriggerName&&
        x.Type.toLowerCase()==="timer"&&x.TriggerDesc.includes(t.cron))));
      if(["verify","audit","repair"].includes(mode))assert.equal(existing.length,timers.length);
    }
    return existing;
  };
  if(mode==="repair"){
    for(const role of ["order"]){
      const name=functions[role];
      stage="check original "+role;
      await check(role,false,version-1);
      await details(role,previous);
      const {folder,names:files}=await check(role,true,version);
      const {stdout:zip}=await exec(join(process.env.SystemRoot,"System32","tar.exe"),
        ["-cf","-","--format","zip","-b","1","-C",folder,...files],{encoding:"buffer",windowsHide:true});
      const end=zip.lastIndexOf(Buffer.from("504b0506","hex"));
      assert(end>0&&zip.readUInt16LE(end+10)===files.length);
      stage="update "+role;
      active();
      await tcb("api","scf","UpdateFunctionCode","--body",JSON.stringify({Namespace:env,
        FunctionName:name,InstallDependency:"TRUE",ZipFile:zip.subarray(0,end+22).toString("base64")}));
      console.log(role,"update accepted");
    }
    return;
  }
  if(mode==="deploy"){
    for(const role of roles){
      const name=functions[role];
      stage="check "+role;
      await check(role);
      if(!names.includes(name)){
        stage="deploy "+role;
        assert(!(await list()).includes(name));
        active();
        await tcb("fn","deploy",name,"--dir",join(dir,role),"--runtime","Nodejs20.19","--install-dependency","true");
        console.log(role,"deployment returned");
      }
      stage="verify "+role;
      await details(role);
    }
    return;
  }
  stage="check deployed functions";
  const [,existing]=await Promise.all(roles.map(async role=>{
    await check(role,false,role==="order"?version:version-1);
    return details(role,role==="order"?revised:previous);
  }));
  if(mode==="schedule"){
    for(const t of timers){
      if(existing.some(x=>x.TriggerName===t.name))continue;
      active();
      stage="timer "+t.name;
      await tcb("api","scf","CreateTrigger","--body",JSON.stringify({Namespace:env,
        FunctionName:functions.timer,Type:"timer",TriggerName:t.name,TriggerDesc:t.cron,Enable:"OPEN"}));
    }
    return console.log("bounded triggers registered",timers.length);
  }
  if(mode==="verify"){
    stage="deny requests without identity";
    await Promise.all(Object.values(functions).map(async name=>{
      active();
      const res=await tcb("fn","invoke",name,"-d",JSON.stringify({action:"resolve",key:"a".repeat(32)}));
      assert(res.InvokeResult===0&&!res.ErrMsg);
      assert.deepEqual(typeof res.RetMsg==="string"?JSON.parse(res.RetMsg):res.RetMsg,{denied:true});
    }));
    console.log("three entries verified; no identity denied");
  }
  stage="read timer heartbeat";
  const [beat]=await db({find:table,filter:{_id:"cart_trial_heartbeat"},limit:1},"QUERY");
  if(!beat)return console.log("no heartbeat yet");
  assert(num(beat.start)===start&&num(beat.at)>=start&&num(beat.at)<start+7200000);
  console.log("timer confirmed",beijing(num(beat.at)),"checked",num(beat.checked));
}
checkReady().catch(e=>{
  const code=["ERR_ASSERTION","ENOENT","EEXIST"].includes(e.code)?e.code:"unavailable";
  const line=e.stack?.match(/checkout_p5_cart_trial_live\.mjs:(\d+)/)?.[1];
  console.error(stage,code,line??"");
  process.exitCode=1;
});
