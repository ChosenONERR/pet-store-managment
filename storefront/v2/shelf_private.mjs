// Independent developer preview. Only checked display projections cross this boundary.
import { readFile, writeFile, mkdir, lstat, readdir, rename } from "node:fs/promises";
import { join, dirname, resolve, basename } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { setTimeout as sleep } from "node:timers/promises";
import { checkManifest, checkImage, sha, digest } from "./cloud_catalog.mjs";
import { build } from "./shelf_build.mjs";
import { trialFiles } from "./shelf_trial.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const old = resolve(here,"../../outputs/xingban_shelf_cloud");
const base = resolve(here,"../../outputs/xingban_shelf_private");
const phone = resolve(here,"../../outputs/xingban_shelf_logo");
const site = "D:/pet_store/website";
const state = "D:/PetstarData/state";
const json = async path => JSON.parse(await readFile(path,"utf8"));
const bytes = async path => (await readFile(path,"utf8")).replaceAll("\r\n","\n");
const check = (ok, label) => { if (!ok) throw Error(label); };
async function create(path,data) {
  await mkdir(dirname(path),{recursive:true});
  await writeFile(path,data,{flag:"wx",mode:0o600});
  check((await readFile(path)).equals(Buffer.from(data)),"本机文件回读不一致");
}

export function projection(packet) {
  check(sha(JSON.stringify(packet.doc))===packet.key,"清单变化");
  const images = checkManifest(packet.doc);
  let total = 0;
  for (const [key,limit] of images) {
    const raw = packet.image(key);
    checkImage(raw,key,limit);
    total += raw.length;
  }
  const rows = packet.doc.rows.map(row => ({...row,
    code:/^(kw)?\d{4}$/i.test(row.code) ? row.code.replace(/^kw/i,"") : null
  }));
  const doc = {...packet.doc,rows};
  checkManifest(doc);
  const raw = JSON.stringify(doc);
  return {raw,revision:sha(raw),images,total};
}

export function accept(c, previous, historicalDay, now=Date.now()) {
  check(Number.isSafeInteger(c.at) && c.at<=now && new Date(c.at+28800000).toISOString().slice(0,10)===c.day,
    "商品批次时间异常");
  if (previous && c.at===previous.at) return false;
  check(!previous || c.at>previous.at,"拒绝倒退批次");
  check(now-c.at<=30*3600000 || (!previous && c.day===historicalDay && now-c.at<48*3600000),
    "批次超过时限");
  return true;
}
export async function loadCandidate() {
  // Run the reviewed projection at its original location, so relative image caches resolve.
  for (const file of ["store_bridge.mjs","data.mjs","cloud_catalog.mjs","shop_index.mjs","sync_transfer.mjs"]) {
    check(await bytes(join(here,file))===await bytes(join(site,"storefront/v2",file)),"业务投影版本已变");
  }
  const {candidate} = await import(pathToFileURL(join(site,"storefront/v2/store_bridge.mjs")));
  return candidate(join(site,"outputs/customer_storefront_preview"),state);
}
export async function settings() {
  const cfg = await json(join(old,"functions/shelfTrial/trial.json"));
  const probe = await json(join(old,"probe/shelfTrial/trial.json"));
  check(cfg.appid===(await json(join(old,"project.config.json"))).appid && cfg.appid===probe.appid &&
    cfg.env===probe.env && /^xingban-pet-[a-z0-9]{17}$/.test(cfg.env) && digest(cfg.member),"内测项目不匹配");
  return cfg;
}
// xml2js allows sax >=0.6.0. sax 2 requires Node 22; both catalog functions run on 16.
export function catalogPackage(manifest) {
  const sax="1.8.1";
  return JSON.stringify({...manifest,dependencies:{...manifest.dependencies,sax},
    overrides:{...manifest.overrides,sax}});
}
export async function bundle(cfg) {
  const {appid,env}=cfg;
  const files=await build({appid,env});
  const trial=await trialFiles(appid,env);
  // Share the trial UI, with private stock and timestamps on the two catalogue pages.
  const mini = new Map();
  for (const [name,data] of trial) {
    if (name.startsWith("mini/")) mini.set(name,data);
  }
  mini.set("mini/source.js",files.get("mini/source.js")
    .replace('name: "shelf"', 'name: "shelfPrivate"')
    .replace("petstar:shelf:","petstar:shelfPrivate:")
    .replace("store: true","store: false")
    .replace("const requireStock = false;", "const requireStock = true;"));
  mini.set("mini/pages/catalog.wxml",files.get("mini/pages/catalog.wxml"));
  mini.set("mini/pages/home.wxml",files.get("mini/pages/home.wxml"));
  mini.set("project.config.json",files.get("project.config.json"));
  const server=new Map();
  for (const file of ["cloud_catalog.mjs","shop_index.mjs","shelf_reader.mjs","package.json"])
    server.set(file,files.get("functions/shelf/"+file));
  server.set("index.js",await bytes(join(here,"shelf_private.cjs")));
  server.set("package.json",catalogPackage(JSON.parse(server.get("package.json"))));
  return {mini,server,trial};
}
async function prepareMini(cfg) {
  const {mini}=await bundle(cfg);
  check((await json(join(base,"project.config.json"))).appid===cfg.appid,"原项目不匹配");
  for (const name of ["owner.js","owner.png"]) {
    const data=await readFile(join(old,"mini",name));
    check(data.equals(await readFile(join(base,"mini",name))) && data.equals(await readFile(join(site,"outputs/xingban_demo_contact_20261215",name))),"名片有变");
    mini.set("mini/"+name,data);
  }
  for (const [key,data] of mini) {
    const path=join(phone,key);
    try { check((await readFile(path)).equals(Buffer.from(data)),"已有私测包不同，停止覆盖"); }
    catch (err) { if (err.code!=="ENOENT") throw err; await create(path,data); }
  }
}
async function prepare(c,previous) {
  const packet=await c.packet();
  const view=projection(packet);
  const folder=randomUUID().replaceAll("-","");
  const directory=join(base,"batches",c.at+"-"+folder);
  const images={};
  let added=0;
  await mkdir(directory,{recursive:true});
  for (const [key,limit] of view.images) {
    const existing=previous?.images[key];
    if (existing) {
      check(/^[a-f0-9]{32}$/.test(existing),"旧图目录异常");
      images[key]=existing;
    } else {
      const data=packet.image(key);
      checkImage(data,key,limit);
      await create(join(directory,"upload",key+".webp"),data);
      images[key]=folder;
      added++;
    }
  }
  const info={edition:3,day:c.day,at:c.at,cards:c.cards,revision:view.revision,folder,images};
  await create(join(directory,"catalog.json"),view.raw);
  await create(join(directory,"prepared.json"),JSON.stringify(info));
  console.log("校验完成",c.day,c.cards,"张商品卡",packet.doc.rows.length,"个规格",added,"张待传图");
  return {directory,info};
}
// Never print CLI output: it can include temporary signed URLs and account metadata.
const run = promisify(execFile);
const wxCli = "D:\\Tencent\\微信web开发者工具\\cli.bat";
const safePath = value => {
  check(!/[%"!&|<>^\r\n]/.test(value),"非预期路径");
  return '"'+value+'"';
};
async function cli(command) {
  const result=await run("cmd.exe",["/d","/s","/c",'"'+command+'"'],{
    windowsHide:true,windowsVerbatimArguments:true,timeout:1200000,maxBuffer:32*1024*1024
  }).catch(()=>{ throw Error("云工具执行失败，请检查授权及网络"); });
  return result.stdout;
}
export async function deployRegistration(cfg,project) {
  const path=join(project,"functions","shelfGuest");
  const policy=await json(join(path,"guest.json"));
  check(/^xingban-pet-[a-z0-9]{17}$/.test(cfg.env) && policy.env===cfg.env &&
    policy.appid===cfg.appid && policy.owner===cfg.member && digest(policy.owner) &&
    /^[a-f0-9]{32}$/.test(policy.batch) && Number.isSafeInteger(policy.start) &&
    policy.start<=Date.now() && Date.now()-policy.start<7200000 &&
    resolve(project)===resolve(here,"../../outputs/xingban_shelf_candidate/guest-"+policy.batch+"/server"),
    "测试登记目标不符");
  await cli(safePath(wxCli)+" cloud functions deploy --env "+cfg.env+" --project "+safePath(project)+
    " --paths "+safePath(path)+" --remote-npm-install");
}
export async function deployGuestShop(cfg,project,batch,member) {
  const path=join(project,"functions","shelfGuest");
  const policy=await json(join(path,"customer.json"));
  check(/^[a-f0-9]{32}$/.test(batch) && /^xingban-pet-[a-z0-9]{17}$/.test(cfg.env) &&
    policy.env===cfg.env && policy.appid===cfg.appid && policy.access==="members" &&
    Array.isArray(policy.members) && policy.members.length===1 && policy.members[0]===member &&
    digest(member) && member!==cfg.member && Number.isSafeInteger(policy.start) &&
    policy.start<=Date.now() && Date.now()-policy.start<300000 &&
    project===resolve(here,"../../outputs/xingban_shelf_candidate/guest-"+batch+"/acceptance/server"),
    "验收目标不符");
  await cli(safePath(wxCli)+" cloud functions deploy --env "+cfg.env+" --project "+safePath(project)+
    " --paths "+safePath(path)+" --remote-npm-install");
}
export async function deployCustomer(cfg,project,name) {
  check(["shelfCustomer","shelfWish"].includes(name) && /^xingban-pet-[a-z0-9]{17}$/.test(cfg.env) &&
    dirname(dirname(project))===resolve(here,"../../outputs/xingban_shelf_candidate") &&
    /^\d{13}-[a-f0-9-]{36}$/.test(basename(dirname(project))) && basename(project)==="server","顾客部署目标异常");
  const path=join(project,"functions",name);
  const policy=await json(join(path,"customer.json"));
  check(policy.env===cfg.env && policy.appid===cfg.appid && policy.access==="customers" &&
    !("members" in policy),"顾客身份策略不符");
  const entry=await readFile(join(path,"index.js"),"utf8");
  check(entry.startsWith(name==="shelfWish"?"// Customer quota: ":"// Customer catalog: "),"顾客构建不符");
  await cli(safePath(wxCli)+" cloud functions deploy --env "+cfg.env+" --project "+safePath(project)+
    " --paths "+safePath(path)+" --remote-npm-install");
}
export async function deployMember(cfg,project,name) {
  check(["shelfCustomer","shelfWish"].includes(name) && /^xingban-pet-[a-z0-9]{17}$/.test(cfg.env),"候选目标异常");
  const path=join(project,"functions",name);
  const policy=await json(join(path,"customer.json"));
  check(policy.env===cfg.env && policy.appid===cfg.appid && policy.access==="members" &&
    policy.members?.length===1 && policy.members[0]===cfg.member,"未限定已核验成员");
  await cli(safePath(wxCli)+" cloud functions deploy --env "+cfg.env+" --project "+safePath(project)+
    " --paths "+safePath(path)+" --remote-npm-install");
}

export async function tcb(cfg,args) {
  const text=await cli("npm.cmd exec --offline --yes --package=@cloudbase/cli@3.10.1 -- tcb "+
    args+" --env-id "+cfg.env+" --json");
  let result;
  try { result=JSON.parse(text); } catch { throw Error("未收到有效云端回执"); }
  check(result && !result.error && result.success!==false,"云端请求失败");
  return result.data ?? result;
}
export function privateAccess(value) {
  // Classic storage returns a preset ACL with no custom rule.
  if (value && typeof value === "object" && "acl" in value) {
    if (value.acl === "ADMINONLY")
      return value.rule === null && Object.keys(value).every(k=>["acl","aclDesc","rule"].includes(k));
    if (value.acl !== "CUSTOM") return false;
  }
  const raw=value?.Rule ?? value?.rule ?? value?.rules ?? value;
  let rules=raw;
  if(typeof raw==="string") {
    try { rules=JSON.parse(raw); } catch { return false; }
  }
  return !!rules && Object.keys(rules).sort().join("|")==="read|write" &&
    [rules.read,rules.write].every(flag=>flag===false || flag==="false");
}
export async function storageRoot(cfg) {
  const env=await tcb(cfg,"env detail");
  const detail=env.EnvInfo ?? env.envInfo ?? env;
  const stores=detail.Storages ?? detail.storages;
  const bucket=stores?.[0]?.Bucket ?? stores?.[0]?.bucket;
  check((detail.EnvId ?? detail.envId)===cfg.env && stores?.length===1 &&
    typeof bucket==="string" && /^[a-z0-9-]+$/.test(bucket),"未核实星伴存储归属");
  check(privateAccess(await tcb(cfg,"storage rules get")),"云存储未确认仅管理员可读写");
  return "cloud://"+cfg.env+"."+bucket+"/shelfPrivate";
}
export function unconfirmedWrite(entries) {
  return !entries.includes("receipt.json") && (entries.includes("upload.started") || entries.includes("functions"));
}
async function receipts(watching=false) {
  const batches=join(base,"batches");
  const dirs=await readdir(batches,{withFileTypes:true}).catch(err=>{
    if(err.code!=="ENOENT")throw err;
    return [];
  });
  const passed=[], pending=[];
  for (const item of dirs) {
    if (!item.isDirectory() || !/^\d{13}-[a-f0-9]{32}$/.test(item.name)) continue;
    const directory=join(batches,item.name);
    const entries=await readdir(directory);
    if(watching && unconfirmedWrite(entries))throw Error("存在未确认云端写入");
    if (entries.includes("receipt.json")) passed.push(await json(join(directory,"receipt.json")));
    else if (entries.includes("prepared.json")) pending.push({directory,info:await json(join(directory,"prepared.json"))});
  }
  const previous=passed.sort((a,b)=>b.at-a.at || (b.edition||1)-(a.edition||1))[0];
  return {previous,pending};
}
async function verifyFolder(dir,keys,limits) {
  const names=await readdir(dir);
  check(names.length===keys.length,"图片批次数量不符");
  for (const key of keys) {
    const path=join(dir,key+".webp");
    check((await lstat(path)).isFile(),"异常图片路径");
    checkImage(await readFile(path),key,limits.get(key));
  }
}
async function upload(cfg,root,batch,previous,view) {
  const {directory,info}=batch;
  check(info.revision===view.revision && directory===join(base,"batches",info.at+"-"+info.folder) &&
    /^[a-f0-9]{32}$/.test(info.folder) && Object.keys(info.images).length===view.images.size &&
    (await bytes(join(directory,"catalog.json")))===view.raw,"暂存清单变化");
  const keys=[];
  for(const key of view.images.keys()) {
    if (info.images[key]===info.folder) keys.push(key);
    else check(previous && info.images[key]===previous.images[key] && previous.root===root,
      "旧图未经核验");
  }
  if (!keys.length) return;
  const uploadDir=join(directory,"upload");
  await verifyFolder(uploadDir,keys,view.images);
  const cloud="shelfPrivate/"+info.folder;
  const files=await readdir(directory);
  if (!files.includes("upload.started")) {
    await create(join(directory,"upload.started"),"private\n");
    await tcb(cfg,"storage upload "+safePath(uploadDir)+" "+cloud+"/ --times 2");
  }
  // On ambiguous upload status never overwrite: try a fresh readback, then stop on any mismatch.
  const target=join(directory,"verified",randomUUID());
  await mkdir(target,{recursive:true});
  await tcb(cfg,"storage download "+cloud+"/ "+safePath(target)+" --dir");
  await verifyFolder(target,keys,view.images);
}

export async function verifyPrivateFunction(invoke,source) {
  const fn=await invoke("fn detail shelfPrivate");
  check(fn.Status==="Active" && fn.Type==="Event" && fn.Handler==="index.main" &&
    Array.isArray(fn.Triggers) && !fn.Triggers.length && typeof fn.CodeInfo==="string" &&
    fn.CodeInfo.replaceAll("\r\n","\n").trim()===source.replaceAll("\r\n","\n").trim(),
    "云端函数入口或类型未核实");
  const result=await invoke("fn invoke shelfPrivate");
  let ret=result.RetMsg;
  if(typeof ret==="string")ret=JSON.parse(ret);
  check(result.InvokeResult===0 && !result.ErrMsg && ret?.denied===true && Object.keys(ret).length===1,
    "未通过无身份拒绝验证");
}

async function deploy(cfg,root,batch,view) {
  const {directory,info}=batch;
  const {server}=await bundle(cfg);
  const target=join(directory,"functions","shelfPrivate");
  server.set("catalog.json",view.raw);
  server.set("private.json",JSON.stringify({...cfg,root,edition:info.edition,updatedAt:info.at,revision:view.revision,images:info.images}));
  for(const [name,data] of server) await create(join(target,name),data);
  check((await readdir(target)).length===server.size,"函数包含非预期文件");
  const current=await loadCandidate();
  check(current.at===info.at && current.day===info.day &&
    projection(await current.packet()).revision===info.revision,"部署前批次有变");
  check(await storageRoot(cfg)===root,"部署前存储有变");
  const prefix=safePath(wxCli)+" cloud functions ";
  const common=" --env "+cfg.env+" --project "+safePath(base);
  await cli(prefix+"deploy"+common+" --paths "+safePath(target)+" --remote-npm-install");
  await verifyPrivateFunction(args=>tcb(cfg,args),server.get("index.js"));
  await create(join(directory,"receipt.json"),JSON.stringify({...info,root}));
  console.log("私测部署命令完成，需微信端核对",info.day,info.cards);
}
async function sync(mode,day,stage=async()=>{}) {
  const cfg=await settings();
  await stage("读取候选");
  const c=await loadCandidate();
  await stage("核对回执",c.at);
  const {previous,pending}=await receipts(mode==="--watch");
  if(mode==="--watch")check(previous,"首次部署须手动核对");
  if(day)check(c.day===day,"需重新核对指定日期");
  if(mode==="--mini") {
    check(previous?.edition===3 && previous.at===c.at && previous.day===day &&
      previous.revision===projection(await c.packet()).revision,"当前私测批次不匹配");
    await prepareMini(cfg);
    console.log("已回读独立私测前端",day,c.cards);
    return;
  }
  if(mode==="--verify"){
    check(previous?.edition===3 && previous.at===c.at && previous.day===day && previous.revision===projection(await c.packet()).revision &&
      await storageRoot(cfg)===previous.root,"内测批次或存储不一致");
    await verifyPrivateFunction(args=>tcb(cfg,args),await bytes(join(here,"shelf_private.cjs")));
    console.log("已核对私测批次、权限、函数入口与无身份拒绝",day);
    return;
  }
  if(!accept(c,previous,day)) {
    // One explicit same-day upgrade. The watcher still never replays a receipt.
    if(!day || (previous.edition||1)>=3 || previous.day!==day) return;
    check(Date.now()-c.at<=30*3600000,"批次超过时限");
  }
  await stage("校验本机商品包");
  await prepareMini(cfg);
  const batch=pending.find(p=>p.info.edition===3 && p.info.at===c.at) ?? await prepare(c,previous);
  if(mode==="--prepare"){
    const view=projection(await c.packet());
    check(batch.info.revision===view.revision && await bytes(join(batch.directory,"catalog.json"))===view.raw,
      "本机私测批次变化");
    const keys=[...view.images.keys()].filter(k=>batch.info.images[k]===batch.info.folder);
    if(keys.length)await verifyFolder(join(batch.directory,"upload"),keys,view.images);
    console.log("已回读私测包",c.day,c.cards,keys.length);
    return;
  }
  await stage("核对存储");
  const root=await storageRoot(cfg);
  const view=projection(await c.packet());
  await stage("上传及回读图片");
  await upload(cfg,root,batch,previous,view);
  await stage("更新并验证商品函数");
  await deploy(cfg,root,batch,view);
}
const watchPath=join(base,"watch.json");
async function saveWatch(state) {
  await writeFile(watchPath+".next",JSON.stringify(state),{flush:true});
  await rename(watchPath+".next",watchPath);
}
export async function watchCycle(previous,runCycle,save=saveWatch) {
  const state={lastFailure:previous.lastFailure,stage:"核对配置"};
  try {
    await runCycle(async (stage,batch)=>{
      state.stage=stage;
      if(batch)state.batch=batch;
      if(stage!=="读取候选" && stage!=="核对回执")await save({...state,at:Date.now()});
    });
    state.failed=false;
    state.stage="已核验";
  } catch {
    state.failed=true;
    state.lastFailure={stage:state.stage,at:Date.now()};
  }
  state.at=Date.now();
  await save(state);
  return state;
}
async function main() {
  const [mode,day,...rest]=process.argv.slice(2);
  check(!rest.length && (mode==="--watch" ? !day : ["--mini","--prepare","--deploy","--verify"].includes(mode) &&
    /^\d{4}-\d{2}-\d{2}$/.test(day)),"需要指定验收批次");
  if(mode!=="--watch")return sync(mode,day);
  let state=await json(watchPath).catch(e=>{if(e.code==="ENOENT")return {};throw e;});
  while(true) {
    state=await watchCycle(state,stage=>sync(mode,undefined,stage));
    await sleep(60000);
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  main().catch(err=>{
    console.error("私测停止",err.code || (/^[\u4e00-\u9fa5，]+$/.test(err.message) ? err.message : "未通过检查"));
    process.exitCode=1;
  });
}
