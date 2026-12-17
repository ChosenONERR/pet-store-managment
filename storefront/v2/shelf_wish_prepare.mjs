import { readFile, mkdir, writeFile, readdir } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { settings, tcb, storageRoot } from "./shelf_private.mjs";
import { phone } from "./shelf_wish_phone.mjs";

const out=fileURLToPath(new URL("../../outputs/",import.meta.url));
const read=path=>readFile(path,"utf8");
const json=async path=>JSON.parse(await read(path));
const check=ok=>{if(!ok)throw Error("mismatch")};
async function make(path,data){
  await mkdir(dirname(path),{recursive:true});
  await writeFile(path,data,{flag:"wx",mode:0o600});
  check((await readFile(path)).equals(Buffer.from(data)));
}
let stage="identity";
try {
  const {appid,env,member}=await settings();
  const base=join(out,"xingban_shelf_private");
  const dirs=(await readdir(join(base,"batches"))).filter(d=>/^\d{13}-[a-f0-9]{32}$/.test(d)).sort();
  const last=join(base,"batches",dirs.at(-1));
  const prev=await json(join(last,"functions/shelfPrivate/private.json"));
  check(prev.appid===appid && prev.env===env && prev.member===member &&
    prev.revision===(await json(join(last,"receipt.json"))).revision);
  stage="function list";
  const cfg={appid,env,member};
  const list=await tcb(cfg,"fn list");
  const next=process.argv[2]==="--next";
  check(process.argv.length===(next?3:2) && list.TotalCount===list.Functions.length &&
    list.Functions.some(f=>f.FunctionName==="shelfPrivate" && f.Status==="Active") &&
    list.Functions.some(f=>f.FunctionName==="shelfWishTrial")===next);
  if(next){
    stage="previous delivery";
    const parent=join(out,"xingban_shelf_wish");
    const history=[];
    for(const batch of (await readdir(parent)).filter(name=>/^[a-f0-9]{32}$/.test(name))){
      const fn=join(parent,batch,"server/functions/shelfWishTrial");
      const c=await json(join(fn,"private.json"));
      check(c.batch===batch && c.appid===appid && c.env===env && c.member===member);
      history.push({fn,batch,start:c.start});
    }
    const previous=history.sort((a,b)=>b.start-a.start)[0];
    const lock=(await read(join(parent,previous.batch,"delivery.lock"))).trim();
    check(/^[a-f0-9]{64}$/.test(lock));
    const receipt=await json(join("D:/PetstarData/state","store_bridge_dm_"+lock+".json"));
    check(receipt.confirmed===true && /^[a-f0-9]{64}$/.test(receipt.hash));
    stage="existing function";
    const fn=await tcb(cfg,"fn detail shelfWishTrial");
    const source=await read(join(previous.fn,"index.js"));
    check(fn.Status==="Active" && fn.Type==="Event" && fn.Handler==="index.main" &&
      Array.isArray(fn.Triggers) && !fn.Triggers.length &&
      fn.CodeInfo.replaceAll("\r\n","\n").trim()===source.replaceAll("\r\n","\n").trim());
  }
  stage="private storage";
  const storage=await storageRoot(cfg);
  check(storage===prev.root);
  const batch=randomUUID().replaceAll("-","");
  const root=join(out,"xingban_shelf_wish",batch);
  const start=Date.now();
  Object.assign(cfg,{batch,start,end:start+3600000,bucket:storage.slice(0,-"/shelfPrivate".length)});
  stage="mini";
  const mini=await phone(cfg);
  for(const name of ["owner.js","owner.png"]){
    const d=await readFile(join(base,"mini",name));
    check(d.equals(await readFile(join("D:/pet_store/website/outputs/xingban_demo_contact_20261215",name))));
    mini.set("mini/"+name,d);
  }
  for(const [name,data] of mini){
    if(!["project.config.json","mini/pages/wish.js","mini/pages/wish.wxml","mini/source.js"].includes(name)){
      const existing=await readFile(join(out,"xingban_shelf_logo",name));
      check(existing.equals(Buffer.from(data)) || (typeof data==="string" && existing.toString().replaceAll("\r\n","\n")===data.replaceAll("\r\n","\n")));
    }
    check(!Buffer.from(data).includes(member));
  }
  stage="isolated export";
  for(const [name,data] of mini) await make(join(root,"phone",name),data);
  const fn=join(root,"server/functions/shelfWishTrial");
  await make(join(root,"server/project.config.json"),await readFile(join(base,"project.config.json")));
  await make(join(fn,"index.js"),(await read(new URL("shelf_wish_trial.cjs",import.meta.url))).replace("../miniprogram/need_guard.js","./need_guard.js"));
  await make(join(fn,"need_guard.js"),mini.get("mini/need_guard.js"));
  await make(join(fn,"private.json"),JSON.stringify(cfg));
  await make(join(fn,"package.json"),JSON.stringify({name:"shelf-wish-trial",private:true,main:"index.js",dependencies:{"wx-server-sdk":"3.0.1"}}));
  console.log("ready",mini.size,"files; owner-only; expires",new Date(cfg.end).toISOString());
} catch {console.error("preflight stopped:",stage);process.exitCode=1}
