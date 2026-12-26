// One store and one additive batch only. Never retry an unconfirmed deployment.
import assert from "node:assert/strict";
import {readFile,writeFile,mkdir,readdir,mkdtemp,statfs} from "node:fs/promises";
import {join} from "node:path";
import {createHash,randomBytes} from "node:crypto";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {setTimeout as delay} from "node:timers/promises";
import {checkedHistory} from "./checkout_baseline.mjs";
import {checkBatch,scope,shelfFor,triggerName} from "./checkout_p5_retail.mjs";
import {storeShelfEntry} from "./checkout_p5_store_access.mjs";
import {storeCloud} from "./checkout_p5_store_db.mjs";
import {base,extraDir as dir,extraCodes,appendThree,snapshot,dailyReceipt} from "./checkout_p5_retail_snapshot.mjs";
import {sha} from "./cloud_catalog.mjs";
import {tcb} from "./shelf_private.mjs";

const mode=process.argv[2], source=join(base,"open01/order"), dest=join(dir,"order");
const read=async file=>JSON.parse(await readFile(file,"utf8"));
const save=(file,body)=>writeFile(file,body,{flag:"wx",mode:0o600});
const path=k=>join(dir,k);
const remote="shelfPrivate/retail01/current.json";
let phase="本机快照";

async function run(){
  assert(["check","prepare","activate","verify"].includes(mode)&&process.argv.length===3);
  const {cfg,data,labels}=await snapshot();
  await dailyReceipt(data);
  const {history}=await checkedHistory();
  assert.equal(history.at(-1).info.at,data.updatedAt);
  const products=JSON.parse(data.raw).rows;
  const items=extraCodes.map(code=>products.filter(p=>p.code===code));
  console.log("商品批次",new Date(data.updatedAt).toISOString(),"匹配行数",items.map(g=>g.length));
  assert(items.every(g=>g.length===1));
  const rows=items.flat();
  for(const [i,p] of rows.entries()){
    const title=["牛肉棒","牛肉粒","鸡肉条"][i];
    assert(p.name.startsWith("【"+title+"】")&&p.name.includes("108g/袋")&&p.shelf===5);
    assert(p.single&&p.quantity>=1&&(p.minimum??1)===1);
    assert.equal(Math.round((p.discountPrice??p.originalPrice)*100),[649,849,649][i]);
    console.log(p.code,title,p.quantity,p.discountPrice??p.originalPrice);
  }
  phase="原包";
  const policy=await read(join(source,"policy.json"));
  assert(policy.live&&policy.policy.audience==="customers"&&policy.policy.appid===cfg.appid);
  assert.deepEqual(labels.slice(0,765),policy.labels);
  const files=(await readdir(source)).sort(),hash=createHash("sha256"),pkg={};
  for(const file of files){
    pkg[file]=await readFile(join(source,file));
    hash.update(file).update(pkg[file]);
  }
  assert.equal(hash.digest("hex"),"be3648316b154a8db419933104dbc1f1dca0364e6014583381237e9256681b39");
  const existing=(await readdir(base)).includes("kw5131")?await readdir(dir):[];
  const already=existing.includes("active.json");
  if(mode==="prepare")assert(!existing.length);
  const record=existing.includes("pending.json")?await read(path("pending.json")):makeRecord();
  function makeRecord(){
    assert(["check","prepare"].includes(mode));
    const next={revision:data.revision,labels:rows.map(({id})=>({id,scene:"t2_"+randomBytes(15).toString("base64url")}))};
    return {at:data.updatedAt,data:next,checksum:sha(JSON.stringify(next))};
  }
  const original={labels:policy.labels,valid:policy.labels.filter(l=>data.allowed.includes(l.id))};
  assert.equal(original.valid.length,765);
  const next=appendThree(history,original,record);
  assert.equal(next.valid.length,768);
  const expanded={...data,allowed:next.valid.map(l=>l.id)};
  if(already)assert.deepEqual(data,expanded);
  else assert.deepEqual(data.allowed,policy.labels.map(l=>l.id));
  const updated={...policy,labels:next.labels};
  pkg["policy.json"]=Buffer.from(JSON.stringify(updated));
  phase="离线逐码核对";
  const shelf=shelfFor(checkBatch(expanded,updated),updated.labels);
  const {appid,env}=updated.pair,uid="offline-kw5131";
  const cloud={getWXContext:()=>({ENV:env,APPID:appid,OPENID:uid})};
  const ctx={environment:{WX_APPID:appid,WX_OPENID:uid}};
  const lookup=storeShelfEntry({policy:scope(updated,expanded),pair:updated.pair,cloud},shelf);
  for(const {scene,id} of shelf.labels){
    const event={action:"lookup",scene};
    assert.deepEqual(await lookup(event,ctx),{id});
    assert.deepEqual(await lookup(event,{}),{denied:true});
  }
  console.log("lookup verified",shelf.labels.length);
  phase="云端版本及定时器";
  const {cli,pair}=await storeCloud();
  assert.deepEqual(pair,policy.pair);
  const name="checkoutStoreOrder";
  const scf=(op,x={})=>cli("api","scf",op,"--body",JSON.stringify({Namespace:env,FunctionName:name,...x}));
  const version=async()=>(await scf("GetFunctionAddress")).CodeSha256;
  const active=async()=>{
    const d=await cli("fn","detail",name);
    return d.Status==="Active"&&d.CodeInfo.trim()===pkg["index.js"].toString().trim();
  };
  const timer=async()=>{
    const {Triggers:triggers}=await scf("ListTriggers");
    assert.equal(triggers.length,1);
    const t=triggers[0],cron="0 * * * * * *";
    assert(t.TriggerName===triggerName&&t.Type.toLowerCase()==="timer"&&[1,"1","OPEN"].includes(t.Enable));
    assert(t.TriggerDesc===cron||JSON.parse(t.TriggerDesc).cron===cron);
  };
  const done=existing.includes("order.json");
  const expected=(await read(done?path("order.json"):join(base,"open01/order.json"))).version;
  const [current,ready]=await Promise.all([version(),active(),timer()]);
  assert(current&&current===expected&&ready);
  if(mode==="check")return;
  const disk=await statfs(base);
  assert(disk.bavail*disk.bsize>100*1024*1024);
  if(mode==="prepare"){
    await mkdir(dir);
    await save(path("pending.json"),JSON.stringify(record));
    await mkdir(dest);
    for(const k of files)await save(join(dest,k),pkg[k]);
    console.log("prepared locally; no deployment");
    return;
  }
  assert.deepEqual((await readdir(dest)).sort(),files);
  for(const k of files)assert((await readFile(join(dest,k))).equals(pkg[k]));
  const text=JSON.stringify(expanded),prior=JSON.stringify(data);
  const audit=await mkdtemp(path("compare-"));
  assert(/^[a-zA-Z]:[a-zA-Z0-9_/\\.\-]+$/.test(audit));
  const download=async file=>{
    const local=join(audit,file);
    await tcb(cfg,"storage download "+remote+" "+local);
    return readFile(local,"utf8");
  };
  phase="回读在用商品";
  assert.equal(await download("before.json"),prior);
  let deployed=current;
  if(mode==="activate"){
    assert(!already&&!done&&!existing.includes("attempt")&&record.at===data.updatedAt);
    phase="订单函数仅追加三张码";
    const {stdout:zip}=await promisify(execFile)(join(process.env.SystemRoot,"System32/tar.exe"),
      ["-cf","-","--format","zip","-b","1","-C",dest,...files],
      {encoding:"buffer",windowsHide:true,maxBuffer:8000000});
    const end=zip.lastIndexOf(Buffer.from("504b0506","hex"));
    assert(end>0&&zip.readUInt16LE(end+10)===files.length&&await version()===current);
    await save(path("attempt"),String(Date.now()));
    await scf("UpdateFunctionCode",{InstallDependency:"TRUE",ZipFile:zip.subarray(0,end+22).toString("base64")});
    for(let n=0;n<14;n++){
      await delay(4000);
      if(!await active().catch(()=>false))continue;
      const v=await version();
      if(v&&v!==current){deployed=v;break;}
    }
    assert.notEqual(deployed,current);
    await save(path("order.json"),JSON.stringify({version:deployed}));
    await timer();
    phase="同版追加三条许可";
    const file=join(audit,"current.json");
    await save(file,text);
    assert.equal(await download("prewrite.json"),prior);
    assert.equal((await checkedHistory()).history.at(-1).info.at,record.at);
    await tcb(cfg,"storage upload "+file+" "+remote);
    assert.equal(await download("after.json"),text);
    await save(join(base,"daily",record.at+".kw5131.ok"),JSON.stringify({before:sha(prior),after:sha(text)}));
    await save(path("active.json"),JSON.stringify(record));
    await delay(31000);
  }else assert(done&&already);
  phase="营业回查";
  const invoke=async(fn,event)=>{
    const {RetMsg}=await cli("fn","invoke",fn,"-d",JSON.stringify(event));
    return typeof RetMsg==="string"?JSON.parse(RetMsg):RetMsg;
  };
  const [cat,denied,actual,live]=await Promise.all([invoke("shelfCustomerStore",{check:"retail_locked"}),
    invoke(name,{check:"retail_locked"}),version(),snapshot(),timer()]);
  assert(cat.revision===expanded.revision&&cat.count===768&&denied.denied===true&&actual===deployed);
  assert.deepEqual(live.data,expanded);
  assert.deepEqual(live.labels,next.labels);
  await dailyReceipt(live.data);
  if(!existing.includes("verified.json"))
    await save(path("verified.json"),JSON.stringify({labels:sha(JSON.stringify(live.labels)),version:actual}));
  console.log("verified 768; order timer intact; no customer or money actions");
}
run().catch(e=>{
  console.error("暂停",phase,e.name,e.stack?.match(/checkout_kw5131.mjs:\d+/)?.[0]);
  process.exitCode=1;
});
