// Windows only. No public URL or ability for the phone to choose a recipient.
import {mkdir,readFile,writeFile,rename,readdir} from "node:fs/promises";
import {join,win32} from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath,pathToFileURL} from "node:url";
import {setTimeout as sleep} from "node:timers/promises";
import {settings,tcb,storageRoot} from "./shelf_private.mjs";
import {downloadTarget} from "./shelf_wish_receive.mjs";
import {cleanEntry} from "./cloud_wishes.mjs";
import {sha,digest} from "./cloud_catalog.mjs";
import queue from "./shelf_wish_queue.cjs";
import {follow,sync} from "./shelf_customer_sync.mjs";
import {customerWishEntry} from "./shelf_customer.mjs";

const {keyFor,prefix}=queue;
const live="D:/pet_store/website";
const base=fileURLToPath(new URL("../../outputs/xingban_shelf_wish_queue/",import.meta.url));
const ensure=ok=>{if(!ok)throw Error("未通过核对")};
const json=async path=>JSON.parse(await readFile(path,"utf8"));
const source=async path=>(await readFile(path,"utf8")).replaceAll("\r\n","\n").trim();
const key=id=>prefix+"incoming/"+id+".json";

export function verify(keyName,row) {
  const {id,text}=cleanEntry({id:row.id,text:row.text});
  ensure(digest(row.nonce) && row.text===text && key(id)===keyName &&
    keyFor(row.nonce,sha(text))===id && Number.isSafeInteger(row.at) &&
    row.at>0 && row.at<=Date.now()+300000);
  return {id,text,at:row.at};
}
function index(files,folder) {
  ensure(Array.isArray(files));
  const start=prefix+folder+"/";
  const rows=new Map();
  for (const file of files) {
    if(file.key===start && Number(file.size)===0)continue;
    const leaf=file.key.slice(start.length);
    ensure(file.key.startsWith(start) && /^wish-[a-f0-9]{32}\.json$/.test(leaf) &&
      file.size>0 && file.size<=4096);
    rows.set(leaf.slice(0,-5),file);
  }
  return rows;
}
export async function drain({list,download,deliver,confirm}) {
  const inbox=index(await list("incoming"),"incoming");
  if(!inbox.size)return {sent:0,failed:0};
  const done=index(await list("confirmed"),"confirmed");
  let sent=0,failed=0;
  for(const [id,file] of inbox) {
    if(done.has(id))continue;
    try {
      const row=verify(file.key,await download(file));
      ensure(await deliver(row)===true);
      await confirm(id);
      sent++;
    } catch { failed++; }
  }
  return {sent,failed};
}

async function preflight(cfg) {
  for(const name of ["storefront/v2/store_bridge.mjs","agent/wish_sheet.ps1",
    "agent/wish_receiver.mjs","agent/notify_storefront_owner.mjs"]) {
    ensure(await source(new URL("../../"+name,import.meta.url))===await source(join(live,name)));
  }
  const active=await json(join(base,"../xingban_shelf_candidate/active.json"));
  const entry=active.access==="customers"?(await customerWishEntry()).replaceAll("\r\n","\n").trim():
    (await source(new URL("shelf_wish_queue.cjs",import.meta.url)))
    .replace("../miniprogram/need_guard.js","./need_guard.js");
  ensure(sha(entry)===active.shelfWish);
  const fn=await tcb(cfg,"fn detail shelfWish");
  ensure(fn.Status==="Active" && fn.Type==="Event" && fn.Handler==="index.main" &&
    Array.isArray(fn.Triggers) && !fn.Triggers.length &&
    fn.CodeInfo.replaceAll("\r\n","\n").trim()===entry);
  const result=await tcb(cfg,"fn invoke shelfWish");
  const response=typeof result.RetMsg==="string"?JSON.parse(result.RetMsg):result.RetMsg;
  ensure(result.InvokeResult===0 && !result.ErrMsg && response?.denied===true);
}

async function download(cfg,{key,size}) {
  const {url}=await tcb(cfg,"storage url "+key);
  const result=await fetch(downloadTarget(url,key),{redirect:"error",signal:AbortSignal.timeout(15000)});
  ensure(result.ok);
  const data=Buffer.from(await result.arrayBuffer());
  ensure(data.length===Number(size));
  return JSON.parse(data.toString());
}
async function confirm(cfg,id) {
  const folder=join(base,id);
  ensure(!/[%"!&|<>^\r\n]/.test(folder));
  const body=JSON.stringify({id,status:"confirmed"});
  const path=join(folder,id+".json");
  await mkdir(folder,{recursive:true});
  try { await writeFile(path,body,{flag:"wx",mode:0o600,flush:true}); }
  catch(err){if(err.code!=="EEXIST")throw err;}
  ensure((await readdir(folder)).length===1 && await readFile(path,"utf8")===body);
  const remote=prefix+"confirmed/";
  await tcb(cfg,'storage upload "' + folder + '" '+remote+' --times 1');
  const ack=await download(cfg,{key:remote+id+".json",size:Buffer.byteLength(body)});
  ensure(ack.id===id && ack.status==="confirmed");
}

// The live receiver launches pwsh.exe by name. Scheduled logons lack the editor's PATH.
export function prepareShell(env=process.env,run=spawnSync) {
  const bundled="codex-runtimes/codex-primary-runtime/dependencies/native/powershell";
  const dirs=[
    env.ProgramFiles && win32.join(env.ProgramFiles,"PowerShell/7"),
    env.USERPROFILE && win32.join(env.USERPROFILE,".cache",bundled),
    win32.join("D:/CodexData/cache",bundled)
  ];
  for(const dir of dirs) {
    if(!dir || !win32.isAbsolute(dir) || dir.includes(";"))continue;
    const test=run(win32.join(dir,"pwsh.exe"),["-NoProfile","-NonInteractive","-Version"],
      {windowsHide:true,timeout:10000,encoding:"utf8"});
    if(test.status!==0 || !/^PowerShell 7\./.test(test.stdout))continue;
    env.Path=[dir,...(env.Path||"").split(";").filter(p=>p && p.toLowerCase()!==dir.toLowerCase())].join(";");
    return;
  }
  throw Error("wish_runtime_missing");
}

async function worker(cfg) {
  prepareShell();
  await preflight(cfg);
  const {deliverOnce}=await import(pathToFileURL(join(live,"storefront/v2/store_bridge.mjs")));
  return {
    list:folder=>tcb(cfg,"storage list "+prefix+folder+"/"),
    download:file=>download(cfg,file),
    async deliver(row) {
      ensure(await deliverOnce(row));
      const dm=await json(join(live,"agent/state","store_bridge_dm_"+sha(row.id)+".json"));
      return dm.confirmed===true && dm.hash===sha(row.text);
    },
    confirm:id=>confirm(cfg,id)
  };
}

async function notifyOwner(message,id) {
  const {cli,sendPrivate}=await import(pathToFileURL(join(live,"agent/notify_storefront_owner.mjs")));
  await sendPrivate(message,id,await json(join(live,"agent/state/lark_user_identity.json")),cli);
}

export async function health(previous,result,now,notify=notifyOwner) {
  const problem=result.failed>0;
  const since=previous.since || now;
  const state={at:now,...result,since:problem?since:null,alerted:!!previous.alerted};
  if(result.unavailable)state.lastCheckFailure={at:now,stage:result.stage};
  else if(previous.lastCheckFailure)state.lastCheckFailure=previous.lastCheckFailure;
  const transient=result.unavailable && !result.runtimeMissing;
  if(transient && !previous.failed && !state.alerted)return state;
  const kind=result.runtimeMissing?"runtime":transient?"check":"delivery";
  if(state.alerted)state.alertKind=previous.alertKind;
  if (problem!==state.alerted || (problem && kind!=="check" && state.alertKind!==kind)) {
    const text=result.runtimeMissing?"顾客心愿转交暂停：电脑无法启动 PowerShell 7。恢复后将自动重试，无需重新提交。":
      transient?"心愿自动检查连续未通过（"+result.stage+"），暂时无法确认有无待处理留言。系统将自动重试，请勿重发。":
      problem?"有 "+result.failed+" 条心愿未确认转交，请核对飞书表格和私信回执，勿重复发送。":"顾客心愿转交检查已恢复正常。";
    try {
      await notify(text,"wishes-"+since+(problem?"-"+kind:"-ok"));
      state.alerted=problem;
      state.alertKind=problem?kind:null;
    } catch { state.noticeFailed=true; state.since=since; }
  }
  return state;
}

async function main(mode) {
  ensure(["--check","--watch"].includes(mode) && process.argv.length===3);
  const cfg=await settings();
  if(mode==="--check") {
    await sync("--check");
    const checks=await worker(cfg);
    for(const part of ["incoming","confirmed"]) index(await checks.list(part),part);
    console.log("心愿接收预检通过，未投递");
    return;
  }
  return Promise.all([follow(notifyOwner),watch(cfg)]);
}
async function watch(cfg) {
  await mkdir(base,{recursive:true});
  const path=join(base,"status.json");
  let state=await json(path).catch(e=>{if(e.code==="ENOENT")return {};throw e});
  // A laptop can start without a network, or wake after credentials expired.
  // Stay alive, but never process a row before a successful bound check.
  let checked=0,root,checks;
  for(;;) {
    let result,stage="存储权限";
    try {
      if(!checks || Date.now()-checked>=300000 || Date.now()<checked) {
        const observed=await storageRoot(cfg);
        if(root)ensure(observed===root);
        root=observed;
        stage="接收程序及云函数";
        checks=await worker(cfg);
        checked=Date.now();
      }
      result=await drain({...checks,list:folder=>{
        stage=folder==="incoming"?"收件列表":"确认列表";
        return checks.list(folder);
      }});
    } catch (err) {
      checks=null;
      result={failed:1,unavailable:true,stage};
      if(err.message==="wish_runtime_missing")result.runtimeMissing=true;
    }
    state=await health(state,result,Date.now());
    await writeFile(path+".next",JSON.stringify(state),{mode:0o600,flush:true});
    await rename(path+".next",path);
    if(state.noticeFailed)console.error("心愿提醒未送达");
    await sleep(result.failed?60000:20000);
  }
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)
  main(process.argv[2]).catch(()=>{console.error("心愿接收未启动，请核对授权、函数和本地配置");process.exit(1);});
