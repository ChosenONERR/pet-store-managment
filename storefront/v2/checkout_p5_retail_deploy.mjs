// Private staging only. Receipts guard against updating unrelated versions.
import {storeCloud} from "./checkout_p5_store_db.mjs";
import {cartBundle} from "./checkout_p5_cart_bundle.mjs";
import {snapshot,base} from "./checkout_p5_retail_snapshot.mjs";
import {checkBatch,scope,shelfFor,triggerName} from "./checkout_p5_retail.mjs";
import {storeShelfEntry} from "./checkout_p5_store_access.mjs";
import {path} from "./checkout_p5_notice.mjs";
import {readFile,mkdir,writeFile,readdir} from "node:fs/promises";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {resolve,join} from "node:path";
import assert from "node:assert/strict";
const old=resolve("outputs/checkout_store_server01"),pick=join(old,"pickup02"),catalog=join(old,"services/shelfCustomerStore");
const names={pay:"petstar-pay-2zyv7xbn-demo-scfweb",timer:"checkoutP5CartTick01",order:"checkoutStoreOrder",catalog:"shelfCustomerStore"};
const read=async f=>JSON.parse(await readFile(f,"utf8"));
const save=(f,data)=>writeFile(f,data,{flag:"wx",mode:0o600});
const src=k=>readFile(new URL(k,import.meta.url));
const mode=process.argv[2],batch=process.argv[3];
let stage="local";
async function run(){
  assert(/^stage[0-9]{2}$/.test(batch)&&["check","private","store","verify","schedule","bill"].includes(mode));
  const root=join(base,batch);
  const {cli,api,pair,table,db,access}=await storeCloud();
  const {env,appid}=pair;
  const scf=(op,role,x={})=>cli("api","scf",op,"--body",JSON.stringify({Namespace:env,FunctionName:names[role],...x}));
  const version=async r=>(await scf("GetFunctionAddress",r)).CodeSha256;
  const invoke=async(r,event)=>{
    const {RetMsg}=await cli("fn","invoke",names[r],"-d",JSON.stringify(event));
    return typeof RetMsg==="string"?JSON.parse(RetMsg):RetMsg;
  };
  // The next day's bill must remain readable if stock or shelf bindings change.
  if(mode==="bill"&&!process.argv[4]){
    stage="readonly";
    const files=await readdir(root);
    const receipt=files.filter(f=>/^pay[0-9]{2}\.json$/.test(f)).sort().at(-1)??"pay.json";
    const [pay,timer,security]=await Promise.all([version("pay"),version("timer"),
      api("DescribeSecurityRule",{ResourceType:"FUNCTION"})]);
    const rules=JSON.parse(security.Rule);
    assert(pay&&timer&&rules[names.timer].invoke===false&&rules[names.pay].invoke===false);
    const active=join(base,"open01","pay.json");
    const opened=batch==="stage01"&& (await readdir(base)).includes("open01")&&
      (await readdir(join(base,"open01"))).includes("pay.json");
    assert.equal(pay,(await read(opened?active:join(root,receipt))).version);
    assert.equal(timer,(await read(join(root,"timer.json"))).version);
    for(const [check,n] of [["2026-12-23",2],["2026-12-24",1]]){
      const result=await invoke("timer",{check});
      const {ok,stage:step,count,paidFen,refundedFen}=result;
      console.log(check,{ok,step,count,paidFen,refundedFen});
      if(!ok||count!==n||paidFen!==n||refundedFen!==n)process.exitCode=1;
    }
    return;
  }
  const previous=await read(join(pick,"pay/policy.json"));
  assert.deepEqual(pair,previous.pair);
  assert.deepEqual(pair,await read(join(catalog,"pair.json")));
  const {data,labels}=await snapshot();
  const {revision,updatedAt,root:storage}=data;
  assert.equal(data.allowed.length,765);
  const policy={...previous.policy,edition:"retail01",audience:"pair",maxDue:999999999,
    returnValidCoupons:true,revision,updatedAt};
  const cfg={policy,pair,root:storage,floor:updatedAt,live:false};
  assert.equal(policy.collection,table);
  storeShelfEntry({policy:scope(cfg,checkBatch(data,cfg)),pair},shelfFor(data,labels));
  const packages={pay:{},timer:{},catalog:{},order:{}};
  for(const [key,body] of await cartBundle())if(key.startsWith("private/")&&!key.endsWith("/index.mjs"))
    packages.order[key.slice(8)]=body;
  for(const k of ["store_access","store_pick","retail"]) {
    const file="checkout_p5_"+k+".mjs";
    packages.order[file]=await src(file);
  }
  Object.assign(packages.pay,packages.order,{"host.cjs":await src("checkout_p5_store_host.cjs"),
    "policy.json":JSON.stringify({...cfg,url:previous.url})});
  for(const file of ["scf_bootstrap","package.json","index.js"])packages.pay[file]=await readFile(join(pick,"pay",file));
  for(const file of ["checkout_p5_cart_bill.mjs","checkout_p5_retail_bill.mjs","checkout_p5_pickup_report.mjs"])packages.pay[file]=await src(file);
  Object.assign(packages.order,{"policy.json":JSON.stringify({...cfg,labels}),
    "index.js":await src("checkout_p5_store_entry.cjs"),"checkout_p5_retail_entry.mjs":await src("checkout_p5_retail_entry.mjs"),
    "package.json":await readFile(join(old,names.order,"package.json"))});
  Object.assign(packages.timer,{"index.js":await src("checkout_p5_retail_admin.cjs"),
    "policy.json":JSON.stringify({env}),"package.json":await readFile(join(pick,"timer/package.json"))});
  for(const file of ["original_caller.cjs","pair.json","package.json","cloud_catalog.mjs","shelf_reader.mjs","shop_index.mjs"])
    packages.catalog[file]=await readFile(join(catalog,file));
  Object.assign(packages.catalog,{"index.js":await src("checkout_p5_retail_catalog.cjs"),
    "shelf_caller.cjs":await src("checkout_p5_store_pair.cjs"),"catalogue.cjs":await src("shelf_customer.cjs"),
    "checkout_p5_retail.mjs":await src("checkout_p5_retail.mjs"),
    "customer.json":JSON.stringify({appid,env,access:"customers",root:storage,floor:updatedAt})});
  stage="preflight";
  const roles=Object.keys(names);
  const [security,routes,acl,rows,versions,details]=await Promise.all([
    api("DescribeSecurityRule",{ResourceType:"FUNCTION"}),cli("gateway","route","list"),access(),
    db({find:table,filter:{kind:"order"},projection:{_id:0,"value.status":1,"value.refund.status":1},limit:4},"QUERY"),
    Promise.all(roles.map(version)),Promise.all(["order","catalog"].map(r=>cli("fn","detail",names[r])))]);
  const rules=JSON.parse(security.Rule);
  assert(acl==="ADMINONLY"&&rules[names.pay].invoke===false&&rules[names.timer].invoke===false&&
    rules.checkoutP5WechatNotice.invoke===false&&!rules[names.order]&&!rules[names.catalog]&&
    rules["*"].invoke==="auth != null && auth.loginType != 'ANONYMOUS'");
  assert(routes.length===1&&routes[0].Path===path&&routes[0].Enable&&routes[0].UpstreamResourceName==="checkoutP5WechatNotice"&&
    "https://"+routes[0].domain+path===previous.url);
  assert(rows.length===2&&rows.every(r=>r.value.status==="paid"&&r.value.refund?.status==="refunded"));
  const live=Object.fromEntries(roles.map((r,i)=>[r,versions[i]]));
  const list=await readdir(root).catch(e=>{if(e.code!=="ENOENT")throw e;return [];});
  const before=list.includes("before.json")?await read(join(root,"before.json")):live;
  const payReceipt=list.filter(f=>/^pay[0-9]{2}\.json$/.test(f)).sort().at(-1)??"pay.json";
  const done=r=>list.includes(r+".json");
  for(const r of roles){
    stage="version "+r;
    assert(live[r]&&live[r]===(done(r)?(await read(join(root,r==="pay"?payReceipt:r+".json"))).version:before[r]));
    if(["pay","timer"].includes(r))assert.equal(before[r],(await read(join(pick,r+".json"))).version);
    else {
      const d=details[r==="order"?0:1];
      const expected=done(r)?packages[r]["index.js"]:await readFile(join(r==="order"?join(old,names.order):catalog,"index.js"));
      assert(d.Status==="Active"&&d.CodeInfo.trim()===expected.toString().trim());
    }
  }
  if(mode==="check")return console.log("private preflight passed; bindings",data.allowed.length);
  const deploy=async (r,receipt=r)=>{
    if(done(receipt))return;
    stage="archive "+r;
    const files=Object.keys(packages[r]),dir=join(root,receipt);
    await mkdir(dir);
    for(const k of files)await save(join(dir,k),packages[r][k]);
    const {stdout:zip}=await promisify(execFile)(join(process.env.SystemRoot,"System32/tar.exe"),
      ["-cf","-","--format","zip","-b","1","-C",dir,...files],
      {encoding:"buffer",windowsHide:true,maxBuffer:8000000});
    const end=zip.lastIndexOf(Buffer.from("504b0506","hex"));
    assert(end>0&&zip.readUInt16LE(end+10)===files.length);
    if(r==="pay"){
      const pos=zip.lastIndexOf("scf_bootstrap")-46;
      assert.equal(zip.readUInt32LE(pos),0x02014b50);
      zip[pos+5]=3;zip.writeUInt16LE(0o100755,pos+40);
    }
    assert.equal(await version(r),live[r]);
    stage="update "+r;
    await scf("UpdateFunctionCode",r,{InstallDependency:"TRUE",ZipFile:zip.subarray(0,end+22).toString("base64")});
    for(let i=0;i<14;i++){
      await new Promise(res=>setTimeout(res,4000));
      const d=await cli("fn","detail",names[r]).catch(()=>null);
      if(d?.Status!=="Active")continue;
      const updated=await version(r);
      if(!updated||updated===live[r])continue;
      if(r!=="pay")assert.equal(d.CodeInfo.trim(),packages[r]["index.js"].toString().trim());
      await save(join(root,receipt+".json"),JSON.stringify({version:updated}));
      return console.log(r,"active, restricted");
    }
    throw Error("unconfirmed");
  };
  if(mode==="private"){
    if(!list.length){
      await mkdir(root);
      await save(join(root,"before.json"),JSON.stringify(before));
    }
    await Promise.all(["pay","timer"].map(r=>deploy(r)));
  }else assert(done("pay")&&done("timer"));
  if(mode==="bill"&&process.argv[4]){
    const next=process.argv[4];
    assert(/^pay[0-9]{2}$/.test(next)&&!done(next)&&(payReceipt==="pay.json"||next+".json">payReceipt));
    const original=join(root,"pay");
    for(const [k,v] of Object.entries(packages.pay))if(!["checkout_p5_cart_bill.mjs","checkout_p5_retail_bill.mjs"].includes(k))
      assert((await readFile(join(original,k))).equals(Buffer.from(v)));
    await deploy("pay",next);
  }
  stage="merchant";
  const status=await invoke("timer",{check:"status"});
  console.log("private",status.locked===true,status.retail===true,status.revision===revision,status.stage);
  assert(status.locked&&status.retail&&status.revision===revision);
  if(["private","bill"].includes(mode)){
    for(const check of ["2026-12-23","2026-12-24"]){
      const {ok,stage:step,count,paidFen,refundedFen,reasons}=await invoke("timer",{check});
      console.log(check,{ok,step,count,paidFen,refundedFen,reasons});
    }
    return;
  }
  if(mode==="store")await Promise.all(["catalog","order"].map(r=>deploy(r)));
  else assert(roles.every(done));
  stage="readback";
  for(const r of ["catalog","order"]){
    const result=await invoke(r,{check:"retail_locked"});
    console.log(r,result.revision===revision,result.count,result.denied,result.unavailable);
    assert(result.revision===revision&&result.count===765&&(r==="catalog"||result.locked===true));
  }
  const tick={Type:"Timer",TriggerName:triggerName};
  assert.equal((await invoke("order",tick)).locked,true);
  const triggers=async()=>(await scf("ListTriggers","order")).Triggers;
  const cron="0 * * * * * *";
  let existing=await triggers();
  if(mode==="schedule"&&existing.length===0){
    await scf("CreateTrigger","order",{Type:"timer",TriggerName:triggerName,TriggerDesc:cron,Enable:"OPEN"});
    existing=await triggers();
  }
  console.log("minute trigger",existing.length,existing[0]?.TriggerName===triggerName,existing[0]?.Enable);
  if(mode==="schedule"){
    const t=existing[0];
    assert(existing.length===1&&t.TriggerName===triggerName&&t.Type.toLowerCase()==="timer"&&
      [1,"1","OPEN"].includes(t.Enable)&&(t.TriggerDesc===cron||JSON.parse(t.TriggerDesc).cron===cron));
    const file=join(base,"enabled");
    if((await readdir(base)).includes("enabled"))assert.equal(await readFile(file,"utf8"),batch);
    else await save(file,batch);
  }
}
run().catch(e=>{console.error("stopped:",stage,e.code??e.name,e.stack?.match(/retail_\w+\.mjs:\d+/)?.[0]);process.exitCode=1;});
