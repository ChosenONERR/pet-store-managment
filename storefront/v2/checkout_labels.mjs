// Offline P2 trial only. The input history must come from checkedHistory().
import {randomBytes} from "node:crypto";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {checkedHistory,sameSpec} from "./checkout_baseline.mjs";
import {cloudCatalog,sha} from "./cloud_catalog.mjs";
import saleUnit from "./checkout_unit.js";

const price = row=>row.discountPrice ?? row.originalPrice;
const index = history=>history.map(({raw,info})=>{
  const doc=JSON.parse(raw);
  const rows=new Map(doc.rows.map(r=>[r.id,r]));
  const codes=new Map();
  for(const r of doc.rows) codes.set(r.code,(codes.get(r.code)||0)+1);
  return {rows,codes,doc,key:info.at+":"+info.revision};
});

function candidates(batches,shelf) {
  const latest=batches.at(-1);
  const available=[...latest.rows.values()].filter(row=>{
    if(row.shelf!==shelf || !row.single || row.quantity<1 ||
       !row.code || row.code[0]!==String(shelf) || latest.codes.get(row.code)!==1) return false;
    let seen=false;
    for(const b of batches){
      const item=b.rows.get(row.id);
      if(item && !sameSpec(item,row) || !item && seen) return false;
      if(item) seen=true;
    }
    return true;
  }).sort((a,b)=>a.code.localeCompare(b.code));
  const selected=new Set();
  const moved=available.filter(r=>batches.some(b=>b.rows.has(r.id)&&b.rows.get(r.id).code!==r.code));
  for(const r of moved.slice(0,2))selected.add(r);
  // Same-name variants are useful test cases, never an identity lookup.
  for(const r of available) {
    const sibling=available.find(s=>s.name===r.name && s.spec!==r.spec);
    if(sibling){selected.add(r);selected.add(sibling);break;}
  }
  const next=available.findIndex((r,i)=>i>0 && Number(r.code)===Number(available[i-1].code)+1);
  if(next>0) { selected.add(available[next-1]); selected.add(available[next]); }
  if(available.length<6)throw Error("合格规格不足，停止选样");
  for(const r of available) {
    if(selected.size===6)break;
    selected.add(r);
  }
  return [...selected].sort((a,b)=>a.code.localeCompare(b.code));
}

export function issuePilot(history) {
  const batches=index(history);
  const labels=[5,6].flatMap(s=>candidates(batches,s)).map(({id})=>({
    id,scene:"t2_"+randomBytes(15).toString("base64url")
  }));
  const data={edition:"trial-v1",batches:batches.map(b=>b.key),labels};
  return {data,checksum:sha(JSON.stringify(data))};
}

function slip(row) {
  return {shelf:row.shelf,kw:row.code,name:row.name,spec:row.spec,
    unit:saleUnit(row),cents:Math.round(price(row)*100)};
}

export function openPilot(record,history) {
  const {data,checksum}=record;
  const batches=index(history), latest=batches.at(-1);
  if(data.edition!=="trial-v1" || sha(JSON.stringify(data))!==checksum ||
     !data.batches.length || data.batches.some((key,i)=>key!==batches[i]?.key))
    throw Error("映射或历史批次不符，停止扫码");
  const issued=batches[data.batches.length-1], later=batches.slice(data.batches.length);
  const catalog=cloudCatalog(latest.doc);
  const labels=new Map(), ids=new Set();
  for(const {id,scene} of data.labels){
    const original=issued.rows.get(id);
    if(!original || !/^t2_[A-Za-z0-9_-]{20}$/.test(scene)||labels.has(scene)||ids.has(id))
      throw Error("试用码或规格绑定无效");
    ids.add(id);
    const row=latest.rows.get(id);
    let state="ok";
    if(!row)state="removed";
    else if(later.some(b=>!b.rows.has(id)||!sameSpec(original,b.rows.get(id))))state="review";
    labels.set(scene,{id,row,state});
  }
  function resolve(scene){
    const label=labels.get(scene);
    if(!label)return {state:"invalid"};
    if(label.state!=="ok")return {state:label.state};
    const product=catalog.detail(label.id);
    if(product?.id!==label.id)return {state:"review"};
    return {state:"ok",product};
  }
  // The caller supplies only physically confirmed slips, never a print-job receipt.
  function changes(confirmed=new Map()){
    return [...labels].map(([scene,{row,state}])=>{
      if(state!=="ok")return {scene,flags:[state]};
      if(!row.code || !row.shelf || row.code[0]!==String(row.shelf) || latest.codes.get(row.code)!==1)
        return {scene,flags:["review"]};
      const old=confirmed.get(scene), current=slip(row);
      const flags=[];
      if(!old)flags.push("new");
      else {
        if(old.kw!==current.kw || old.shelf!==current.shelf)flags.push("moved");
        if(old.cents!==current.cents||old.unit!==current.unit)flags.push("price");
      }
      if(row.quantity<(row.minimum??1))flags.push("stock");
      return {scene,current,flags};
    });
  }
  return {resolve,changes};
}

async function run(){
  const [mode,batch]=process.argv.slice(2);
  if(!["--new","--check"].includes(mode)||!/^pilot[0-9]{2,6}$/.test(batch))throw Error("需要试点批次");
  const {history}=await checkedHistory();
  const dir=new URL("../../outputs/checkout_p2_"+batch+"/",import.meta.url);
  const file=new URL("trial.json",dir);
  if(mode==="--new"){
    const record=issuePilot(history);
    openPilot(record,history);
    await mkdir(dir);
    await writeFile(file,JSON.stringify(record),{flag:"wx"});
  }
  const pilot=openPilot(JSON.parse(await readFile(file,"utf8")),history);
  const rows=pilot.changes();
  const products=rows.map(r=>pilot.resolve(r.scene).product).filter(Boolean);
  console.log({date:history.at(-1).info.day,batches:history.length,matched:products.length,
    variants:products.filter(p=>products.some(q=>q.name===p.name && q.spec!==p.spec)).length,
    review:rows.filter(r=>!r.current).length});
  for(const shelf of [5,6])console.log(shelf+"号架",rows.filter(r=>r.current?.shelf===shelf)
    .map(r=>"KW"+r.current.kw).join(" "));
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
  run().catch(()=>{console.error("试点核验未完成，请检查批次、回执及文件是否已存在。");process.exitCode=1;});
