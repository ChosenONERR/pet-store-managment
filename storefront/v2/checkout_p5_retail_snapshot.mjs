// Local publisher: only a verified daily receipt can advance the private store catalogue.
import assert from "node:assert/strict";
import {mkdir,readFile,writeFile,readdir,mkdtemp} from "node:fs/promises";
import {resolve,join} from "node:path";
import {pathToFileURL} from "node:url";
import {checkedHistory,sameSpec} from "./checkout_baseline.mjs";
import {classify,bindShelf} from "./checkout_scan_labels.mjs";
import {settings,storageRoot,tcb} from "./shelf_private.mjs";
import {checkManifest,sha} from "./cloud_catalog.mjs";

export const base=resolve("outputs/checkout_store_retail01");
export const extraDir=join(base,"kw5131");
export const extraCodes=["5131","5132","5133"];
const read=async file=>JSON.parse(await readFile(file,"utf8"));
const remote="shelfPrivate/retail01/";
export function retained(history,record){
  const start=history.findIndex(h=>h.info.revision===record.data.revision);
  assert(start>=0);
  const {ready}=classify(history.slice(0,start+1));
  const labels=bindShelf({revision:record.data.revision,labels:[]},record,ready).labels;
  return {labels,valid:unchanged(history,start,labels)};
}
function unchanged(history,start,labels){
  const rows=h=>JSON.parse(h.raw).rows;
  const first=new Map(rows(history[start]).map(p=>[p.id,p]));
  let valid=labels;
  for(const h of history.slice(start+1)){
    const items=rows(h),map=new Map(items.map(p=>[p.id,p])),counts=new Map();
    for(const p of items)counts.set(p.code,(counts.get(p.code)||0)+1);
    valid=valid.filter(({id})=>{
      const p=map.get(id),initial=first.get(id);
      return p&&sameSpec(initial,p)&&p.code===initial.code&&p.shelf===initial.shelf&&counts.get(p.code)===1;
    });
  }
  return valid;
}
export function appendThree(history,original,record){
  const start=history.findIndex(h=>h.info.at===record.at&&h.info.revision===record.data.revision);
  assert(start>=0);
  const {ready}=classify(history.slice(0,start+1));
  const additions=ready.filter(p=>extraCodes.includes(p.kw));
  assert.deepEqual(additions.map(p=>p.kw),extraCodes);
  const extra=bindShelf({revision:history[start].info.revision,labels:original.labels},record,additions).labels;
  const labels=original.labels.concat(extra);
  assert.equal(new Set(labels.map(l=>l.id)).size,labels.length);
  return {labels,valid:original.valid.concat(unchanged(history,start,extra))};
}
export async function snapshot(){
  const {cfg,data,labels}=await localBatch();
  assert(data.root===await storageRoot(cfg));
  return {cfg,data,labels};
}
// Read-only printing relies on a previously verified publish receipt, never a live cloud session.
export async function printBatch(){
  const {cfg,data,labels,history}=await localBatch();
  await dailyReceipt(data);
  return {appid:cfg.appid,data,labels,history};
}
async function localBatch(){
  const {history}=await checkedHistory(),{info,raw}=history.at(-1);
  const record=await read("outputs/checkout_scan_labels01/bindings.json");
  const original=retained(history,record);
  assert(original.labels.length===765&&original.valid.length>0);
  const active=await read(join(extraDir,"active.json")).catch(e=>{if(e.code!=="ENOENT")throw e;return null;});
  const {labels,valid}=active?appendThree(history,original,active):original;
  const cfg=await settings();
  assert(info.at<=Date.now()&&Date.now()-info.at<30*3600000);
  const images={};
  for(const key of checkManifest(JSON.parse(raw)).keys()){
    assert(/^[a-f0-9]{32}$/.test(info.images[key]));
    images[key]=info.images[key];
  }
  const allowed=valid.map(l=>l.id);
  const data={raw,updatedAt:info.at,revision:info.revision,root:info.root,images,allowed};
  return {cfg,data,labels,history};
}
export async function dailyReceipt(data){
  const file=join(base,"daily",String(data.updatedAt));
  const initial=await readFile(file+".ok","utf8");
  const expected=sha(JSON.stringify(data));
  if(initial!==expected){
    const supplement=await read(file+".kw5131.ok");
    assert(supplement.before===initial&&supplement.after===expected);
  }
}
export async function publish(expectedAt){
  const {cfg,data}=await snapshot();
  if(expectedAt!==undefined)assert.equal(data.updatedAt,expectedAt);
  const folder=join(base,"daily");
  await mkdir(folder,{recursive:true});
  const receipts=(await readdir(folder)).filter(s=>/^\d{13}\.ok$/.test(s)).sort();
  const text=JSON.stringify(data),stamp=String(data.updatedAt);
  assert(/^\d{13}$/.test(stamp)&&(!receipts.length||stamp+".ok">=receipts.at(-1)));
  if(receipts.includes(stamp+".ok")){
    await dailyReceipt(data);
    return;
  }
  const dir=await mkdtemp(join(folder,stamp+"-"));
  assert(/^[a-zA-Z]:[a-zA-Z0-9_/\\.\-]+$/.test(dir));
  const file=join(dir,"current.json"),copy=join(dir,"readback.json");
  await writeFile(file,text,{flag:"wx",mode:0o600});
  await tcb(cfg,"storage upload "+file+" "+remote+"current.json");
  await tcb(cfg,"storage download "+remote+"current.json "+copy);
  assert.equal(await readFile(copy,"utf8"),text);
  await writeFile(join(folder,stamp+".ok"),sha(text),{flag:"wx"});
  console.log("retail snapshot verified",JSON.parse(data.raw).date,data.allowed.length);
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url&&process.argv[2]==="publish")
  publish().catch(e=>{console.error("snapshot stopped",e.name,e.stack.match(/snapshot\.mjs:\d+/)?.[0]);process.exitCode=1;});
