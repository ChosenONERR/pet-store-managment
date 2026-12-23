// One authorized batch only. No production API, automatic renewal or cleanup.
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {mkdir,readFile,readdir,writeFile} from "node:fs/promises";
import {resolve} from "node:path";
import {settings,tcb} from "./shelf_private.mjs";

const action=process.argv[2]??"";
const payment=action.startsWith("payment-"),mode=payment?action.slice(8):action;
const name=payment?"checkoutP5PaymentTrial":"checkoutP5OrderTrial";
const table=payment?"checkout_p5_trial02":"checkout_p5_trial01";
const dir=resolve(payment?"outputs/checkout_p5_live02":"outputs/checkout_p5_live01"),fn=dir+"/function";
const save=(file,data)=>writeFile(file,data,{flag:"wx"});
const source=file=>readFile(new URL(file,import.meta.url));
const json=async file=>JSON.parse(await readFile(file,"utf8"));
const arg=data=>{
  const raw=JSON.stringify(data);
  assert(!/[&|<>%^!\r\n]/.test(raw));
  return '"'+raw.replace(/(\\*)"/g,(_,slashes)=>slashes+slashes+'\\"')+'"';
};
const beijing=ms=>new Date(ms+28800000).toISOString().slice(0,19);
let stage="preflight";

async function run(){
  assert(["build","deploy","verify"].includes(mode));
  assert(/^[A-Za-z0-9_:./\\-]+$/.test(dir));
  const files=new Map([["index.js",await source(payment?"checkout_p5_payment_trial.cjs":"checkout_p5_cloud.cjs")],
    ["package.json",Buffer.from(JSON.stringify({name:"checkoutp5trial",private:true,main:"index.js",
      dependencies:{"wx-server-sdk":"3.0.1",sax:"1.8.1"},overrides:{sax:"1.8.1"}}))]]);
  for(const file of ["checkout_p5_orders.mjs","checkout_p5_reconcile.mjs","checkout_coupons.mjs","checkout_unit.js"])
    files.set(file,await source(file));
  if(payment)for(const file of ["checkout_p5_payment.mjs","checkout_p5_wechat.mjs","shelf_caller.cjs"])
    files.set(file,await source(file));
  if(mode==="build"){
    await mkdir(dir);
    await mkdir(fn);
    for(const [file,data] of files)await save(fn+"/"+file,data);
  }
  async function checkFiles(policy){
    const allowed=[...files.keys()];
    if(policy)allowed.push("policy.json");
    assert.deepEqual((await readdir(fn)).sort(),allowed.sort());
    for(const [file,data] of files)assert((await readFile(fn+"/"+file)).equals(data));
  }
  await checkFiles(mode==="verify");
  if(mode==="build")return console.log("local function files verified");
  const cfg=await settings();
  assert(/^xingban-pet-[a-z0-9]{17}$/.test(cfg.env));
  async function db(command,type="COMMAND"){
    const data=[{TableName:table,CommandType:type,Command:JSON.stringify(command)}];
    return (await tcb(cfg,"db nosql execute --command "+arg(data))).results[0];
  }
  async function acl(change=false){
    const params={CollectionName:table,EnvId:cfg.env};
    if(change)params.AclTag="ADMINONLY";
    const r=await tcb(cfg,"api tcb "+(change?"Modify":"Describe")+"DatabaseACL --body "+arg(params));
    return (r.Response??r).AclTag;
  }
  async function checkFree(){
    const list=await tcb(cfg,"fn list");
    assert(list.TotalCount===list.Functions.length&&!list.Functions.some(f=>f.FunctionName===name));
  }
  const read=async p=>(await db({find:table,filter:{_id:p.batch},limit:1},"QUERY"))[0];
  const num=x=>Number(x?.$numberDouble??x?.$numberInt??x?.$numberLong??x);
  const active=p=>Number.isSafeInteger(p.start)&&p.start<=Date.now()&&Date.now()<p.start+7200000;
  if(mode==="deploy"){
    await checkFree();
    assert.deepEqual(await db({listCollections:1,filter:{name:table},nameOnly:true}),[]);
    const policy={start:Date.now(),batch:randomBytes(16).toString("hex")};
    await save(fn+"/policy.json",JSON.stringify(policy));
    await save(dir+"/start.json",JSON.stringify({start:policy.start,until:policy.start+7200000}));
    console.log("Beijing expiry",beijing(policy.start+7200000));
    stage="create";
    assert.equal(num((await db({create:table}))[0].ok),1);
    console.log("new collection created");
    stage="isolate new collection";
    if(await acl()!=="ADMINONLY")await acl(true);
    assert.equal(await acl(),"ADMINONLY");
    console.log("admin-only verified");
    stage="seed";
    assert(active(policy)&&!await read(policy));
    const row={_id:policy.batch,start:policy.start,rev:0,payload:JSON.stringify({done:[]})};
    if(payment)Object.assign(row,{leaseUntil:0,payload:JSON.stringify({done:[],workers:[]})});
    await db({insert:table,documents:[row]},"INSERT");
    const stored=await read(policy);
    assert(stored.payload===row.payload&&num(stored.rev)===0&&num(stored.start)===policy.start);
    console.log("empty batch verified");
    stage="deploy";
    await checkFiles(true);
    assert.deepEqual(await json(fn+"/policy.json"),policy);
    await checkFree();
    assert(active(policy));
    await tcb(cfg,"fn deploy "+name+" --dir "+fn+" --runtime Nodejs20.19 --install-dependency true");
    return console.log("deployment returned");
  }
  const p=await json(fn+"/policy.json"), stamp=await json(dir+"/start.json");
  assert(active(p)&&p.start===stamp.start&&stamp.until===p.start+7200000&&/^[a-f0-9]{32}$/.test(p.batch));
  stage="verify resources";
  assert.equal(await acl(),"ADMINONLY");
  const f=await tcb(cfg,"fn detail "+name);
  assert(f.Type==="Event"&&f.Status==="Active"&&f.Handler==="index.main"&&f.Triggers?.length===0);
  const clean=str=>String(str).replaceAll("\r","").trim();
  assert(clean(f.CodeInfo)===clean(files.get("index.js")));
  console.log("entry and isolation verified");
  const invoke=async op=>{
    assert(active(p));
    const response=await tcb(cfg,"fn invoke "+name+(op?" -d "+arg({batch:p.batch,op}):""));
    assert(response.InvokeResult===0&&!response.ErrMsg);
    const result=typeof response.RetMsg==="string"?JSON.parse(response.RetMsg):response.RetMsg;
    assert(!result.unavailable);
    return result;
  };
  stage="denial";
  assert.deepEqual(await invoke(),{denied:true});
  stage="verify batch";
  assert(num((await read(p)).start)===p.start);
  if(payment){
    let suppressed=0;
    const steps=["prepare","interrupt","submit","offline","resume","notice","lost","recover","duplicate"];
    for(const [i,op] of steps.entries()){
      stage=op;
      const race=["submit","resume","recover"].includes(op);
      const replies=await Promise.all(race?[invoke(op),invoke(op)]:[invoke(op)]);
      assert(replies.some(r=>r.simulated&&r.rev>=i+1));
      assert(replies.every(r=>r.busy||(r.simulated&&r.rev>=i+1)));
      assert(replies.filter(r=>!r.busy&&!r.replay).length<=1);
      if(race)suppressed++;
      console.log("simulated step verified",op);
    }
    stage="audit payment";
    const audit=await invoke("audit");
    const last=await read(p);
    const {snapshot,done,workers}=JSON.parse(last.payload);
    assert.deepEqual(done,steps);
    assert(workers.length>0&&num(last.leaseUntil)===0&&num(last.rev)===steps.length);
    assert.deepEqual(audit,{simulated:true,orders:1,paid:1,redeemed:1,due:8800,workers:workers.length,rev:steps.length});
    assert(snapshot.book.orders.length===1&&snapshot.book.orders[0][1].status==="paid"&&
      snapshot.book.occupied.length===1&&snapshot.book.transactions.length===1&&
      snapshot.sessions.every(([,s])=>s.next===null&&!s.prepay)&&active(p));
    await save(dir+"/verified.json",JSON.stringify({audit,suppressed,verifiedAt:Date.now()}));
    console.log("payment simulation",audit,"duplicate groups",suppressed,"Beijing expiry",beijing(stamp.until));
    return;
  }
  let retries=0;
  for(const group of [["prepare"],["submitA","submitB"],["submitA"],["cancel"],["close"],
    ["left","right"],["paidA","paidB"],["conflict"]]){
    stage=group.join("+");
    const replies=await Promise.all(group.map(invoke));
    for(const r of replies){
      assert(r.simulated&&Number.isInteger(r.rev));
      retries+=r.retries??0;
    }
    if(stage==="submitA")assert(replies[0].replay);
    console.log("ok",stage);
  }
  stage="audit";
  const audit=await invoke("audit");
  assert.deepEqual(audit,{simulated:true,closed:1,paid:1,review:1,redeemed:1,due:8800,rev:10});
  const last=await read(p);
  const {book,done}=JSON.parse(last.payload);
  assert(num(last.rev)===10&&new Set(done).size===10&&book.orders.length===3&&
    book.occupied.length===1&&book.transactions.length===1&&active(p));
  await save(dir+"/verified.json",JSON.stringify({audit,retries,verifiedAt:Date.now()}));
  console.log("simulated audit",audit,"conflict retries",retries,"Beijing expiry",beijing(stamp.until));
}
run().catch(e=>{console.log("stopped",stage,e.name,e.code);process.exitCode=1;});
