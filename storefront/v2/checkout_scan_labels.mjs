// Local only. A print manifest is not evidence of deployment or installation.
import {readFile,writeFile,mkdir} from "node:fs/promises";
import {randomBytes} from "node:crypto";
import {spawnSync} from "node:child_process";
import {fileURLToPath,pathToFileURL} from "node:url";
import {checkedHistory,sameSpec} from "./checkout_baseline.mjs";
import {verifiedShelf} from "./checkout_p5_store.mjs";
import {storeShelfEntry} from "./checkout_p5_store_access.mjs";
import {cloudCatalog,sha} from "./cloud_catalog.mjs";
import saleUnit from "./checkout_unit.js";
import {scanner} from "./checkout_scan.js";

const base=new URL("../../outputs/",import.meta.url);
const dir=new URL("checkout_scan_labels01/",base);
const json=async path=>JSON.parse(await readFile(new URL(path,base),"utf8"));
function check(ok,msg){if(!ok)throw Error(msg);}
export function classify(history){
  const seen=new Map(),changed=new Set();
  let rows,last=new Set();
  for(const {raw} of history){
    rows=JSON.parse(raw).rows;
    for(const r of rows){
      if(seen.has(r.id)&&(!last.has(r.id)||!sameSpec(r,seen.get(r.id))))changed.add(r.id);
      seen.set(r.id,r);
    }
    last=new Set(rows.map(r=>r.id));
  }
  const counts=new Map();
  for(const r of rows)counts.set(r.code,1+(counts.get(r.code)||0));
  const ready=[],hold=[];
  for(const r of rows){
    const code=r.code, minimum=r.minimum??1;
    const reason=!code?"未填货号":counts.get(code)>1?"货号重复":
      !/^[1-6]\d{3}$/.test(code)||+code[0]!==r.shelf?"货架待核":
      changed.has(r.id)?"规格有变":!r.single&&!r.spec?.trim()?"缺少规格":
      r.quantity<minimum?"库存不足":"";
    const cents=Math.round(100*(r.discountPrice??r.originalPrice));
    check(cents>0&&Number.isSafeInteger(cents),"缺少价格");
    (reason?hold:ready).push({id:r.id,kw:code,shelf:r.shelf,name:r.name,spec:r.spec,
      unit:saleUnit(r),minimum,cents,reason});
  }
  const compare=(a,b)=>(a.kw??"9999").localeCompare(b.kw??"9999");
  return {ready:ready.sort(compare),hold:hold.sort((a,b)=>a.reason.localeCompare(b.reason)||compare(a,b))};
}

export function bindShelf(shelf,record,ready){
  const {data,checksum}=record;
  check(data.revision===shelf.revision&&sha(JSON.stringify(data))===checksum&&
    data.labels.length===ready.length,"价签批次有变，需复核");
  const used=new Set(shelf.labels.map(l=>l.scene));
  for(const [i,{scene,id}] of data.labels.entries()){
    check(id===ready[i].id&&!used.has(scene)&&/^t2_[\w-]{20}$/.test(scene),"货号对应关系无效");
    used.add(scene);
  }
  return {...shelf,labels:data.labels};
}

async function replay(shelf,rows){
  const appid="wx"+"1".repeat(16),env="local-only",identityBatch="b".repeat(32);
  const actor=user=>sha([appid,env,user].join(":"));
  const pair={appid,env,identityBatch,owner:actor("shop"),guest:sha(identityBatch+actor("guest"))};
  const policy={appid,env,revision:shelf.revision,access:"customers",collection:"checkout_p5_cart_store01",shopOwner:pair.owner};
  const cloud={getWXContext:()=>({ENV:env,APPID:appid,OPENID:"guest"})};
  const call=storeShelfEntry({policy,pair,cloud},shelf);
  const doc=JSON.parse(shelf.raw),catalog=cloudCatalog(doc);
  const stock=new Map(doc.rows.map(p=>[p.id,p.quantity]));
  for(const r of rows){
    const app={busy:new Set(),lines:{},snapshots:{},unchecked:new Set(),applyLine(id,n,min,p){
      this.lines[id]=Math.max(n,min);this.snapshots[id]=p;
    }};
    const scan=scanner(app,async scene=>{
      const {id}=await call({action:"lookup",scene},{environment:{WX_APPID:appid,WX_OPENID:"guest"}});
      check(id===r.id,"解析规格不符");
      const product=catalog.detail(id);
      check(product.code===r.kw&&Math.round(100*(product.discountPrice??product.originalPrice))===r.cents,"商品信息不符");
      return {state:"ok",product:{...product,quantity:stock.get(id)}};
    });
    const result=await scan.begin("cart")(r.scene);
    check(result.state==="added"&&result.id===r.id&&result.qty===r.minimum,"扫码核对失败");
  }
}
async function run(){
  const [mode,python]=process.argv.slice(2);
  check(["issue","check","print","print-color"].includes(mode),"请选择操作");
  const {history}=await checkedHistory(),{ready,hold}=classify(history);
  const shelf=await verifiedShelf(),day=history.at(-1).info.day;
  check(shelf.raw===history.at(-1).raw&&ready.length>0,"快照不一致");
  const old=(await json("checkout_store_server01/checkoutStoreOrder/policy.json")).shelf;
  const captions=await json("checkout_p2_pilot01/captions.json");
  const sample=ready.flatMap(r=>{
    const hit=shelf.labels.find(l=>l.id===r.id);
    if(!hit||!old.labels.some(l=>l.id===r.id&&l.scene===hit.scene))return [];
    const cap=captions.find(c=>c.name===r.name&&c.spec===r.spec&&!c.hold);
    const prev=JSON.parse(old.raw).rows.find(p=>p.id===r.id);
    if(!cap||prev.code!==r.kw||Math.round(100*(prev.discountPrice??prev.originalPrice))!==r.cents)return [];
    return [{...r,title:cap.title,variant:cap.variant,scene:hit.scene}];
  });
  check(sample.length>0,"缺少实测样张");
  const data=mode==="issue"?{revision:shelf.revision,labels:ready.map(({id})=>({id,scene:"t2_"+randomBytes(15).toString("base64url")}))}:null;
  const record=data?{data,checksum:sha(JSON.stringify(data))}:await json("checkout_scan_labels01/bindings.json");
  const next=bindShelf(shelf,record,ready);
  const rows=ready.map((r,i)=>({...r,scene:next.labels[i].scene}));
  await replay(old,sample);
  await replay(next,rows);
  if(mode==="issue"){
    await mkdir(dir,{recursive:true});
    await writeFile(new URL("bindings.json",dir),JSON.stringify(record),{flag:"wx",mode:0o600});
  }
  console.log({day,sample:sample.length,stocked:ready.length,hold:hold.length,
    reasons:hold.reduce((m,r)=>({...m,[r.reason]:(m[r.reason]||0)+1}),{}),
    shelves:[1,2,3,4,5,6].map(n=>ready.filter(r=>r.shelf===n).length)});
  const color=mode==="print-color";
  if(color){
    const cfg=await json("checkout_store_retail01/open01/order/policy.json");
    check(cfg.live&&cfg.policy.revision===shelf.revision&&cfg.labels.length===rows.length&&
      cfg.labels.every(({id,scene},i)=>id===rows[i].id&&scene===rows[i].scene),"正式价签绑定不匹配");
    const categories=new Map(JSON.parse(shelf.raw).rows.map(p=>[p.id,p.category]));
    for(const row of rows)row.category=categories.get(row.id);
  }
  if(mode==="print"||color){
    const r=spawnSync(python,["-B",fileURLToPath(new URL("checkout_scan_labels.py",import.meta.url))],
      {cwd:fileURLToPath(dir),input:JSON.stringify({sample,rows,hold,day,color}),encoding:"utf8",windowsHide:true});
    if(r.status!==0)throw Error("排版失败 "+(r.error?.code||r.stderr?.split("\n").at(-2)?.slice(0,80)));
    console.log(r.stdout);
  }
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
  run().catch(e=>{console.error(e.message);process.exitCode=1;});
