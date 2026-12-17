// A single reviewed phone batch only. No scheduler, queue replay or raw CLI output.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { sha } from "./cloud_catalog.mjs";
import { cleanEntry } from "./cloud_wishes.mjs";
import { settings, tcb, storageRoot } from "./shelf_private.mjs";

function check(ok) { if (!ok) throw Error("unverified"); }

// Accept only the HTTPS object returned by the bound admin CLI, never a phone URL.
export function downloadTarget(url,key){
  const u=new URL(url);
  const storage=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.storage\.tcloudbase\.com$/.test(u.hostname);
  check(u.protocol==="https:" && !u.username && !u.password && !u.port && !u.hash &&
    (u.hostname.endsWith(".myqcloud.com") || u.hostname.endsWith(".tcb.qcloud.la") ||
      (storage && u.search.length>1)) && u.pathname==="/"+key);
  return u;
}

export function verifyRow(cfg,key,row) {
  const {id,text}=cleanEntry({id:row.id,text:row.text});
  check(id==="wish-"+sha(cfg.batch+":"+text).slice(0,32) &&
    key==="shelfWishTrial/"+cfg.batch+"/"+id+".json" &&
    Number.isSafeInteger(row.at) && row.at>=cfg.start && row.at<cfg.end &&
    row.at<=Date.now()+300000);
  return {id,text,at:row.at};
}

async function publishStatus(dir,cfg,id,status){
  const folder=join(dir,"receipt");
  check(!/[%"!&|<>^\r\n]/.test(folder));
  await mkdir(folder);
  await writeFile(join(folder,id+".json"),JSON.stringify({batch:cfg.batch,id,status}),
    {flag:"wx",mode:0o600});
  await tcb(cfg,'storage upload "' + folder + '" shelfWishReceipts/'+cfg.batch+'/ --times 1');
}

let stage="batch";
async function receive(batch,mode){
  check(/^[a-f0-9]{32}$/.test(batch));
  const dir=fileURLToPath(new URL("../../outputs/xingban_shelf_wish/"+batch+"/",import.meta.url));
  const cfg=JSON.parse(await readFile(join(dir,"server/functions/shelfWishTrial/private.json"),"utf8"));
  const bound=await settings();
  check(cfg.env===bound.env && cfg.appid===bound.appid && cfg.member===bound.member &&
    cfg.batch===batch && cfg.end-cfg.start===3600000 && Date.now()>=cfg.start &&
    Date.now()<cfg.end+3600000);
  stage="storage";
  const root=await storageRoot(cfg);
  check(root===cfg.bucket+"/shelfPrivate");
  const prefix="shelfWishTrial/"+batch+"/";
  const waiting=mode==="--await-one";
  let files;
  for(;;){
    if(waiting && Date.now()>=cfg.end){console.log("closed");return;}
    files=await tcb(cfg,"storage list "+prefix);
    check(Array.isArray(files));
    if(files.length || !waiting)break;
    await sleep(Math.min(10000,Math.max(0,cfg.end-Date.now())));
  }
  if(files.length===0) {console.log("empty");return;}
  check(files.length===1);
  if(waiting)check(await storageRoot(cfg)===root && Date.now()<cfg.end);
  const {key,size}=files[0];
  check(key.startsWith(prefix) && /^wish-[a-f0-9]{32}\.json$/.test(key.slice(prefix.length)) && size>0 && size<=4096);
  stage="signed URL";
  const {url}=await tcb(cfg,"storage url "+key);
  const u=downloadTarget(url,key);
  stage="download";
  const response=await fetch(u,{signal:AbortSignal.timeout(15000),redirect:"error"});
  check(response.ok);
  const data=Buffer.from(await response.arrayBuffer());
  check(data.length===Number(size));
  stage="integrity";
  const row=verifyRow(cfg,key,JSON.parse(data));
  if(mode==="--check"){console.log("one verified, no delivery");return;}
  stage="bound receiver";
  const live="D:/pet_store/website/";
  for(const file of ["storefront/v2/store_bridge.mjs","agent/wish_sheet.ps1",
      "agent/wish_receiver.mjs","agent/notify_storefront_owner.mjs"]){
    const read=async p=>(await readFile(p,"utf8")).replaceAll("\r\n","\n");
    check(await read(new URL("../../"+file,import.meta.url))===await read(join(live,file)));
  }
  const {deliverOnce}=await import(pathToFileURL(join(live,"storefront/v2/store_bridge.mjs")));
  await writeFile(join(dir,"delivery.lock"),sha(row.id),{flag:"wx",mode:0o600,flush:true});
  stage="Feishu";
  try {
    check(await deliverOnce(row));
    const receipt=JSON.parse(await readFile(join(live,"agent/state/store_bridge_dm_"+sha(row.id)+".json"),"utf8"));
    check(receipt.confirmed===true && receipt.hash===sha(row.text));
  } catch (error) {
    await publishStatus(dir,cfg,row.id,"failed").catch(()=>{});
    throw error;
  }
  console.log("sheet and DM confirmed");
  stage="phone receipt only";
  await publishStatus(dir,cfg,row.id,"confirmed");
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const [, ,mode,batch]=process.argv;
  check(["--check","--deliver","--await-one"].includes(mode) && process.argv.length===4);
  receive(batch,mode).catch(()=>{
    console.error(stage,"未确认，请核对当前批次、锁和飞书回执，勿重发。");process.exitCode=1;
  });
}
