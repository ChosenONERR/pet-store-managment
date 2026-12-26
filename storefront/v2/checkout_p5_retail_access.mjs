// Offline-only rehearsal; no deployment or enable switch in this module.
import {readFile,writeFile,mkdir,readdir} from "node:fs/promises";
import {join} from "node:path";
import {createRequire} from "node:module";
import {storeShelfEntry} from "./checkout_p5_store_access.mjs";
import {scope,shelfFor,checkBatch} from "./checkout_p5_retail.mjs";
import {base} from "./checkout_p5_retail_snapshot.mjs";
import assert from "node:assert/strict";
const read=async path=>JSON.parse(await readFile(path,"utf8"));
const require=createRequire(import.meta.url);
async function run(){
  const stage=process.argv[2];
  assert(/^stage\d{2}$/.test(stage));
  const source=join(base,stage),destination=join(source,"offline-access");
  const batch=await read(join(source,"order/policy.json"));
  const candidates=(await readdir(join(base,"daily"))).filter(s=>s.startsWith(batch.floor+"-"));
  assert.equal(candidates.length,1);
  const item=checkBatch(await read(join(base,"daily",candidates[0],"readback.json")),batch);
  const {appid,env}=batch.policy;
  const user="offline-reviewer",wx={ENV:env,APPID:appid,OPENID:user};
  const cloud={getWXContext:()=>wx},ctx={environment:{WX_APPID:appid,WX_OPENID:user}};
  const shelf=shelfFor(item,batch.labels);
  assert.equal(shelf.labels.length,765);
  assert.equal(new Set(shelf.labels.map(l=>l.id)).size,765);
  const config={...batch,policy:{...batch.policy,audience:"customers"}};
  const handler=cfg=>storeShelfEntry({policy:scope(cfg,item),pair:cfg.pair,cloud},shelf);
  const future=handler(config),locked=handler(batch);
  for(const {id,scene} of shelf.labels){
    const input={action:"lookup",scene};
    assert.deepEqual(await locked(input,ctx),{denied:true});
    assert.deepEqual(await future(input,ctx),{id});
    assert.deepEqual(await future(input,{}),{denied:true});
  }
  await mkdir(destination);
  for(const role of ["order","pay"]){
    const cfg=await read(join(source,role,"policy.json"));
    assert(cfg.live===false&&cfg.policy.audience==="pair");
    cfg.policy.audience="customers";
    await writeFile(join(destination,role+".json"),JSON.stringify(cfg),{flag:"wx",mode:0o600});
  }
  for(const role of ["shelfCustomerStore","shelfWishStore"]){
    const dir=join("outputs/checkout_store_server01/services",role);
    const cfg=await read(join(dir,"customer.json"));
    assert.equal(require(join(process.cwd(),dir,"shelf_caller.cjs")).caller(cfg,cloud,ctx),null);
    const file=join(destination,role+".cjs");
    await writeFile(file,await readFile(join(dir,"original_caller.cjs")),{flag:"wx",mode:0o600});
    const {caller}=require(file);
    assert(caller(cfg,cloud,ctx)&&caller(cfg,cloud,ctx)!==batch.pair.owner&&!caller(cfg,cloud,{}));
  }
  console.log("765 offline matches; normal and reviewer role only; staging still locked");
}
run().catch(e=>{console.error(e.name,e.stack?.match(/retail_access\.mjs:\d+/)?.[0]);process.exitCode=1;});
