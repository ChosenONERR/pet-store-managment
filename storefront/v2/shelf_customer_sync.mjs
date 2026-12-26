// Never retrigger a merchant export. Only mirror a verified private shelf receipt.
import {readFile,writeFile,readdir,rename} from "node:fs/promises";
import {join,basename} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {setTimeout as sleep} from "node:timers/promises";
import {settings,storageRoot,tcb,deployMember,deployCustomer,loadCandidate} from "./shelf_private.mjs";
import {prepare,currentBatch} from "./shelf_customer.mjs";
import {sha,digest} from "./cloud_catalog.mjs";

const root=fileURLToPath(new URL("../../outputs/xingban_shelf_candidate/",import.meta.url));
const status=join(root,"active.json");
const read=async path=>JSON.parse(await readFile(path,"utf8"));
const ensure=(ok,why)=>{if(!ok)throw Error(why);};
const fingerprint=source=>sha(source.replaceAll("\r\n","\n").trim());

export function needsSync(previous,info) {
  ensure(digest(previous.revision) && Number.isSafeInteger(previous.at) && info.at>=previous.at,"rollback");
  if (info.at===previous.at) ensure(info.revision===previous.revision,"changed revision");
  return info.at>previous.at;
}

async function verify(cfg,name,expected,deploying=false) {
  let fn=await tcb(cfg,"fn detail "+name);
  for(let n=0;deploying && n<3 && (fn.Status!=="Active" || fingerprint(fn.CodeInfo || "")!==expected);n++){
    await sleep(2000);
    fn=await tcb(cfg,"fn detail "+name);
  }
  ensure(fn.Status==="Active" && fn.Type==="Event" && fn.Handler==="index.main" &&
    Array.isArray(fn.Triggers) && !fn.Triggers.length && typeof fn.CodeInfo==="string" &&
    fingerprint(fn.CodeInfo)===expected,"source");
  const result=await tcb(cfg,"fn invoke "+name);
  const reply=typeof result.RetMsg==="string"?JSON.parse(result.RetMsg):result.RetMsg;
  if(deploying && reply?.unavailable && [400,401,403,404,409,"module","check","storage"].includes(reply.probe))
    console.error("quota probe failed",reply.probe);
  ensure(result.InvokeResult===0 && !result.ErrMsg && reply?.denied===true && Object.keys(reply).length===1,"identity");
}

// Some IDE builds create an empty sample function on the first call. Never invoke it.
const sample="8ffe4af1afe0de2c4f7088cb444fdfd80363ea22f31a5a5f1dd5e9cb47e20cca";
async function isSample(cfg,name) {
  const fn=await tcb(cfg,"fn detail "+name);
  return fn.Status==="Active" && fn.Type==="Event" && fn.Handler==="index.main" &&
    fn.Triggers?.length===0 && fingerprint(fn.CodeInfo)===sample;
}

export function accessFor(previous,mode) {
  const current=previous && Object.hasOwn(previous,"access")?previous.access:"members";
  ensure(["members","customers"].includes(current),"access");
  if(mode!=="--promote")return current;
  ensure(previous && current==="members","promotion");
  return "customers";
}

export async function sync(mode) {
  const initial=mode==="--install";
  const promote=mode==="--promote";
  ensure(initial || promote || mode==="--check" || mode==="--follow","mode");
  const cfg=await settings();
  const {info}=await currentBatch(cfg);
  const previous=await read(status).catch(e=>{if(e.code!=="ENOENT")throw e;return null;});
  ensure(initial?!previous:!!previous,"state");
  const access=accessFor(previous,mode);
  if(promote)ensure(!needsSync(previous,info),"pending update");
  if (previous && !needsSync(previous,info) && mode==="--follow") return false;
  ensure(await storageRoot(cfg)===info.root,"storage");
  if (mode==="--check") {
    ensure(!needsSync(previous,info),"batch");
    for(const name of ["shelfCustomer","shelfWish"]) await verify(cfg,name,previous[name]);
    return true;
  }
  if(initial) {
    const list=await tcb(cfg,"fn list");
    const targets=list.Functions.filter(f=>["shelfCustomer","shelfWish"].includes(f.FunctionName));
    ensure(list.TotalCount===list.Functions.length && !targets.length,"occupied");
  } else await verify(cfg,"shelfCustomer",previous.shelfCustomer);

  if(promote)await verify(cfg,"shelfWish",previous.shelfWish);
  const mark=join(root,(promote?"promote-":"attempt-")+info.at+".json");
  ensure(!(await readdir(root)).includes(basename(mark)),"unresolved attempt");
  const pack=await prepare(!initial && !promote,access);
  ensure(pack.info.at===info.at && pack.info.revision===info.revision,"changed");
  const project=join(pack.dir,"server");
  const next={...previous,access,at:info.at,revision:info.revision,dir:basename(pack.dir)};
  if(initial || promote)next.phone=next.dir;
  await writeFile(mark,JSON.stringify({dir:next.dir,previous}),{flag:"wx",flush:true});
  const deploy=access==="customers"?deployCustomer:deployMember;
  for(const name of initial || promote?["shelfWish","shelfCustomer"]:["shelfCustomer"]) {
    const folder=join(project,"functions",name);
    const keys=[...pack.server.keys()].filter(k=>k.startsWith("functions/"+name+"/"));
    ensure((await readdir(folder)).length===keys.length,"unexpected files");
    for(const key of keys)
      ensure((await readFile(join(project,key))).equals(Buffer.from(pack.server.get(key))),"modified");
    next[name]=fingerprint(pack.server.get("functions/"+name+"/index.js"));
    console.log("deploy",name);
    await deploy(cfg,project,name);
    if(initial && await isSample(cfg,name)) {
      console.log("new empty template",name);
      await deployMember(cfg,project,name);
    }
    try {
      await verify(cfg,name,next[name],true);
    } catch (err) {
      if (!promote) throw err;
      // A remote package can be installed before cold initialization finishes.
      await sleep(3000);
      await verify(cfg,name,next[name],true);
    }
    console.log("verified",name);
    await writeFile(join(pack.dir,name+".verified"),next[name],{flag:"wx",flush:true});
  }
  await writeFile(status+".next",JSON.stringify(next),{flag:"wx",flush:true});
  await rename(status+".next",status);
  console.log(access,info.day,info.cards);
  return true;
}

// A valid but older receipt can hide a stopped uploader for up to 30 hours.
export async function catalogHealth(previous,snapshot,now,notify) {
  const {watch,local,active,cards}=snapshot;
  const pending=Number.isSafeInteger(local) && local>active;
  const waitingSince=pending ? previous.waitingSince || now : null;
  const grace=5*60000;
  let problem="";
  if(!Number.isSafeInteger(watch?.at) || watch.at>now || now-watch.at>=grace)
    problem="商品任务心跳缺失或超时";
  else if(watch.failed)problem="商品任务未通过核验";
  else if(snapshot.error || !Number.isSafeInteger(local) || !Number.isSafeInteger(active) || active>local)
    problem="顾客端批次核验未通过";
  else if(pending && now-waitingSince>=grace)problem="顾客端商品未跟上本机已核准批次";
  const since=previous.since || now;
  let alerted=!!previous.alerted,noticeFailed=false;
  const failed=!!problem;
  if(failed!==alerted && (failed || !pending)) {
    try {
      await notify(failed?"小程序商品同步异常："+problem+"。请核对任务及云端回执，勿重复导出或部署。":
        "小程序商品同步已恢复，顾客端已核验 "+cards+" 张商品卡。",
        "shelf-"+since+(failed?"-problem":"-ok"));
      alerted=failed;
    } catch {noticeFailed=true;}
  }
  return {at:now,failed,problem,pending,waitingSince,alerted,noticeFailed,
    since:failed||alerted||noticeFailed?since:null};
}

// Mirror only after the ordinary sync has acknowledged the same shelf version.
export async function followRetail(at) {
  const folder=join(root,"../checkout_store_retail01");
  const enabled=await readFile(join(folder,"enabled"),"utf8").catch(e=>{
    if(e.code!=="ENOENT")throw e;
  });
  if(enabled===undefined)return;
  ensure(/^stage\d{2}$/.test(enabled)&&Number.isSafeInteger(at),"retail activation");
  const {publish,base}=await import("./checkout_p5_retail_snapshot.mjs");
  ensure(folder===base,"retail directory");
  if(!(await readdir(join(base,"daily"))).includes(at+".ok"))await publish(at);
  ensure((await readdir(join(base,"daily"))).includes(at+".ok"),"retail receipt");
}

export async function follow(notify) {
  const file=join(root,"monitor.json");
  let state=await read(file).catch(e=>{if(e.code!=="ENOENT")throw e;return {};});
  for(;;) {
    const snapshot={};
    try {
      await sync("--follow");
      const local=await loadCandidate();
      snapshot.local=local.at;
      snapshot.cards=local.cards;
      snapshot.active=(await read(status)).at;
      if(snapshot.active===snapshot.local)await followRetail(snapshot.active);
    } catch {snapshot.error=true;}
    snapshot.watch=await read(join(root,"../xingban_shelf_private/watch.json")).catch(()=>null);
    state=await catalogHealth(state,snapshot,Date.now(),notify);
    await writeFile(file+".next",JSON.stringify(state),{flush:true});
    await rename(file+".next",file);
    await sleep(60000);
  }
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  ensure(process.argv.length===3 && ["--install","--check","--promote"].includes(process.argv[2]),"mode");
  sync(process.argv[2]).then(()=>console.log("verified")).catch(e=>{
    console.error("核对未通过，勿重放",e.code || e.name,e.stack.split("\n").filter(s=>s.startsWith("    at ")).slice(0,3));
    process.exitCode=1;
  });
}
