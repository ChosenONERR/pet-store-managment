// Local-only, single page. Never request new images or refresh the live store.
import assert from "node:assert/strict";
import {spawnSync} from "node:child_process";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {base,extraDir,extraCodes,printBatch} from "./checkout_p5_retail_snapshot.mjs";
import {sha} from "./cloud_catalog.mjs";
import saleUnit from "./checkout_unit.js";

const json=async file=>JSON.parse(await readFile(file,"utf8"));
const folder=resolve("outputs/checkout_scan_labels01/release_01");
const extraFolder="D:/pet_store/website/outputs/checkout_scan_labels01/kw5131_5133";
const destination="D:/PetstarData/价签打印";
class Stop extends Error {}

export function parseItems(input){
  const items=new Map();
  let count=0;
  for(const part of input.split(",")){
    const match=/^([1-6]\d{3})x([1-9]\d?)$/.exec(part);
    if(!match||items.has(match[1])||(count+=Number(match[2]))>32)
      throw new Stop("货号请勿重复，每次最多补打 32 张。");
    items.set(match[1],Number(match[2]));
  }
  return items;
}

export function selectRows(items,doc,allowed,bindings){
  const rows=[],issues=[];
  for(const [kw,n] of items){
    const found=doc.rows.filter(p=>p.code===kw);
    const p=found[0],b=bindings.get(kw);
    const cents=p&&Math.round(100*(p.discountPrice??p.originalPrice));
    const reason=!found.length?"没有此货号":found.length>1?"多个规格共用货号":
      !b?"没有正式码":p.id!==b.id||!allowed.includes(p.id)||p.shelf!==Number(kw[0])?"绑定或规格有变":
      !Number.isSafeInteger(cents)||cents<=0?"售价待核实":"";
    if(reason){issues.push("KW"+kw+"："+reason);continue;}
    const row={kw,cents,shelf:p.shelf,name:p.name,spec:p.spec||"",unit:saleUnit(p),minimum:p.minimum||1};
    if(b.extra&&extraCodes.includes(kw)&&p.name.includes("108g/袋")){
      row.title=["牛肉棒","牛肉粒","鸡肉条"][extraCodes.indexOf(kw)];
      assert(p.name.startsWith("【"+row.title+"】"));
      row.variant="108g/袋";
      row.unit="袋";
    }
    for(let i=0;i<n;i++)rows.push(row);
  }
  if(issues.length)throw new Stop(issues.join("；")+"。未生成整单，请核对或单独发送其余货号。");
  return rows;
}

// The original release receipt covers a whole sorted batch. Derive its key from
// the historical product identities, never from today's possibly reused codes.
async function indexBatch({appid,labels,history}){
  const extra=labels.length===768;
  const dir=extra?extraDir:join(base,"open01");
  const policy=await json(join(dir,"order/policy.json"));
  assert(policy.live&&policy.policy.appid===appid&&policy.policy.audience==="customers");
  assert.deepEqual(labels,policy.labels);
  if(extra)assert.equal((await json(join(dir,"verified.json"))).labels,sha(JSON.stringify(labels)));
  const index=new Map();
  for(const [start,end,root,source] of [
    [0,765,folder,"outputs/checkout_scan_labels01/bindings.json"],
    ...(extra?[[765,768,extraFolder,join(extraDir,"active.json")]]:[])
  ]){
    const record=await json(source);
    const batch=history.find(h=>h.info.revision===record.data.revision);
    const codes=new Map(JSON.parse(batch.raw).rows.map(p=>[p.id,p.code]));
    const entries=labels.slice(start,end).map(({id,scene})=>[codes.get(id),scene,id])
      .sort(([a],[b])=>a.localeCompare(b));
    const key=sha(JSON.stringify([appid,"pages/cart","release",entries.map(([kw,scene])=>[kw,scene])]));
    for(const [kw,,id] of entries){
      assert(!index.has(kw));
      index.set(kw,{id,key,extra:start>0,image:join(root,"codes","KW"+kw+".jpg")});
    }
  }
  return index;
}

export async function render(input,python){
  const items=parseItems(input);
  const batch=await printBatch();
  const index=await indexBatch(batch);
  const doc=JSON.parse(batch.data.raw);
  const rows=selectRows(items,doc,batch.data.allowed,index);
  const digests=new Set();
  for(const kw of items.keys()){
    const {image,key}=index.get(kw);
    try{
      const digest=sha(await readFile(image));
      assert.equal(await readFile(image+".ok","utf8"),sha(key+":"+kw+":"+digest));
      assert(!digests.has(digest));
      digests.add(digest);
      for(const r of rows)if(r.kw===kw)Object.assign(r,{image,digest});
    }catch{throw new Stop("KW"+kw+" 正式码缺失或核验未通过，未生成整单。");}
  }
  const script=fileURLToPath(new URL("checkout_release_labels.py",import.meta.url));
  const result=spawnSync(python,["-B",script,folder,"selected"],{
    input:JSON.stringify({day:doc.date,color:true,wechat:true,rows}),
    maxBuffer:8*1024*1024,timeout:30000,windowsHide:true
  });
  if(result.status!==0||result.stdout.subarray(0,5).toString()!=="%PDF-")
    throw new Stop("PDF 排版或打印校验未通过，请核对规格长度和本机打印环境。");
  const current=await printBatch();
  assert.equal(current.data.updatedAt,batch.data.updatedAt);
  assert.deepEqual(current.labels,batch.labels);
  return {day:doc.date,count:rows.length,pdf:result.stdout};
}

async function main(){
  const [input,python,epoch,hash]=process.argv.slice(2);
  assert(/^\d{13}$/.test(epoch)&&/^[a-f0-9]{64}$/.test(hash)&&process.argv.length===6);
  const age=Date.now()-Number(epoch);
  assert(age>=-60000&&age<=600000);
  const instant=new Date(Number(epoch)+28800000).toISOString();
  const day=instant.slice(0,10),time=instant.slice(11,19).replaceAll(":","");
  const {day:source,count,pdf}=await render(input,python);
  const items=[...parseItems(input).keys()];
  const stem=items.slice(0,3).map(k=>"KW"+k).join("_")+(items.length>3?"_etc":"");
  const dir=join(destination,day);
  const name=time+"_"+stem+"_"+hash.slice(0,20)+".pdf";
  await mkdir(dir,{recursive:true});
  const file=join(dir,name);
  await writeFile(file,pdf,{flag:"wx",mode:0o600});
  assert((await readFile(file)).equals(pdf));
  console.log(JSON.stringify({ok:true,source,count,day,name,digest:sha(pdf)}));
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
  main().catch(e=>{
    const message=e instanceof Stop?e.message:e.code==="EEXIST"?"同一条请求已有记录，请检查价签打印目录。":
      e.code==="ENOSPC"?"磁盘空间不足。":"商品批次或正式码回执未通过校验，请检查最近一次商城同步。";
    console.log(JSON.stringify({ok:false,message}));
    process.exitCode=1;
  });
