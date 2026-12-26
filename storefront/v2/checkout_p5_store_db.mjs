import {cartBundle} from "./checkout_p5_cart_bundle.mjs";
import assert from "node:assert/strict";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {readFile} from "node:fs/promises";
import {resolve,join,dirname} from "node:path";
import {pathToFileURL} from "node:url";
import {settings} from "./shelf_private.mjs";
const exec=promisify(execFile),mode=process.argv[2],table="checkout_p5_cart_store01";
let stage="environment";
export async function storeCloud(){
  const {env,appid,member:owner}=await settings();
  assert(/^[a-f0-9]{64}$/.test(owner));
  const bin=dirname((await exec("cmd.exe",["/d","/c","npm.cmd exec --offline --yes --package=@cloudbase/cli@3.10.1 -- where.exe tcb"],
    {windowsHide:true})).stdout.split(/\r?\n/)[0]);
  assert(bin.toLowerCase().startsWith(resolve(process.env.LOCALAPPDATA,"npm-cache","_npx").toLowerCase()+"\\"));
  const location=join(bin,"../@cloudbase/cli");
  assert.equal(JSON.parse(await readFile(join(location,"package.json"))).version,"3.10.1");
  const exe=join(location,"bin/tcb");
  async function cli(...args){

    const deploy=args[0]==="fn"&&args[1]==="deploy";
    const services=deploy&&["shelfCustomerStore","shelfWishStore"].includes(args[2]);
    const update=args[0]==="api"&&args[1]==="scf"&&args[2]==="UpdateFunctionCode";
    const body=update?args[4]:null;
    if(update)args[4]="-";
    // Pass the code archive through stdin, not the Windows command line.
    const runner='const entry=process.argv[1];process.argv[process.argv.indexOf("--body")+1]=require("node:fs").readFileSync(0,"utf8");require(entry)';
    const job=exec(process.execPath,[...(update?["-e",runner]:[]),exe,...args,"--env-id",env,"--json"],{cwd:deploy?resolve("outputs/checkout_store_server01",services?"services":"."):undefined,windowsHide:true,timeout:deploy||update?160000:45000,maxBuffer:8000000});
    if(update)job.child.stdin.end(body);
    const result=await job;
    const r=JSON.parse(result.stdout),d=r.data?.Response??r.data??r.Response??r;
    assert(!r.error&&r.success!==false&&!d.Error);
    return d;
  }
  const api=(op,extra)=>cli("api","tcb",op,"--body",JSON.stringify({EnvId:env,...extra}));
  const db=async(command,type="COMMAND")=>(await cli("db","nosql","execute","--command",JSON.stringify([
    {TableName:table,CommandType:type,Command:JSON.stringify(command)}]))).results[0];
  const access=async()=>(await api("DescribeDatabaseACL",{CollectionName:table})).AclTag;


  const p=JSON.parse(await readFile("outputs/checkout_p4_live02/server/functions/checkoutP4PickTrial/policy.json","utf8"));
  assert(p.env===env&&p.appid===appid&&p.owner===owner&&/^[a-f0-9]{64}$/.test(p.guest)&&/^[a-f0-9]{32}$/.test(p.identityBatch));

  const pair={appid,env,owner,guest:p.guest,identityBatch:p.identityBatch};
  return {cli,api,db,access,pair,table};
}

async function run(){
  assert(["init","verify","indexes"].includes(mode));
  const {db,api,access}=await storeCloud();
  const manifest=JSON.parse((await cartBundle()).get("manifest.json"));
  const indexes=[manifest.requiredAscendingIndex,...manifest.orderCenterIndexes].map((fields,i)=>({
    name:["cart_pending_due","buyer","history","trade"][i],
    key:Object.fromEntries(fields.map(k=>[k.replace(/^-/,""),k.startsWith("-")?-1:1]))
  }));
  stage="inventory";
  const list=await db({listCollections:1,nameOnly:true,filter:{name:table}});
  assert(Array.isArray(list));
  console.log("matched collections",list.length);
  if(mode==="init"){
    assert.equal(list.length,0);
    stage="create";
    const result=await db({create:table});
    assert.equal(Number(result[0].ok?.$numberDouble??result[0].ok?.$numberInt??result[0].ok),1);
    stage="restrict";
    if(await access()!=="ADMINONLY")await api("ModifyDatabaseACL",{CollectionName:table,AclTag:"ADMINONLY"});
  }else assert.equal(list.length,1);
  stage="acl";
  assert.equal(await access(),"ADMINONLY");
  console.log("ADMINONLY confirmed");
  const inspect=()=>db({listIndexes:table,cursor:{}});
  stage="index list";
  let rows=await inspect();
  if(mode!=="verify"){
    const missing=indexes.filter(i=>!rows.some(r=>r.name===i.name));
    if(missing.length){
      stage="index creation";
      await db({createIndexes:table,indexes:missing});
      rows=await inspect();
    }
  }
  stage="index check";
  console.log("required indexes present",indexes.filter(i=>rows.some(r=>r.name===i.name)).length);
  for(const i of indexes){
    const found=rows.find(r=>r.name===i.name);
    assert(found);
    assert.deepEqual(Object.entries(found.key).map(([k,v])=>[k,Number(v.$numberInt??v.$numberDouble??v)]),Object.entries(i.key));
  }
  console.log("verified all four definitions");
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)run().catch(()=>{console.error("stopped:",stage);process.exitCode=1;});
