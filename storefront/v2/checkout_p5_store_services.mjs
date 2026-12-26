// One-time, additive deployment. Never alter the existing shelf or wish queue.
import {mkdir,readFile,writeFile,readdir} from "node:fs/promises";
import {resolve,join} from "node:path";
import {createRequire} from "node:module";
import assert from "node:assert/strict";
import {storeCloud} from "./checkout_p5_store_db.mjs";
import {currentBatch,functionsFor} from "./shelf_customer.mjs";
import {settings} from "./shelf_private.mjs";
import {sha} from "./cloud_catalog.mjs";
const root=resolve("outputs/checkout_store_server01/services");
const names=["shelfCustomerStore","shelfWishStore"],mode=process.argv[2];
const read=async p=>JSON.parse(await readFile(p,"utf8"));
let stage="preflight";
async function run(){
  assert(["prepare","verify",...names].includes(mode));
  const {pair,cli,api,access}=await storeCloud();
  const {env}=pair;
  const order=await read(join(root,"../checkoutStoreOrder/policy.json"));
  assert.deepEqual(order.pair,pair);
  const cfg=await settings(),{info,raw}=await currentBatch(cfg);
  assert.equal(order.policy.revision,info.revision);
  assert.equal(order.policy.updatedAt,info.at);
  assert.equal(order.shelf.raw,raw);
  const active=await read("outputs/xingban_shelf_candidate/active.json");
  assert(active.revision===info.revision&&active.at===info.at&&active.access==="customers");
  const source=await functionsFor(cfg,info,raw,{mode:"customers"});
  const files=new Map();
  for(const name of names){
    const prefix="functions/"+name.slice(0,-5)+"/";
    for(const [k,v] of source)if(k.startsWith(prefix)){
      const key=k.slice(prefix.length);
      files.set(name+"/"+(key==="shelf_caller.cjs"?"original_caller.cjs":key),v);
    }
    files.set(name+"/shelf_caller.cjs",await readFile(new URL("checkout_p5_store_pair.cjs",import.meta.url)));
    files.set(name+"/pair.json",JSON.stringify(pair));
  }
  files.set("cloudbaserc.json",JSON.stringify({envId:env,functionRoot:".",functions:names.map(name=>({
    name,timeout:25,runtime:"Nodejs20.19",handler:"index.main"}))}));
  stage="local package";
  if(mode==="prepare"){
    await mkdir(root);
    for(const name of names)await mkdir(join(root,name));
    for(const [file,body] of files)await writeFile(join(root,file),body,{flag:"wx",mode:0o600});
  }
  for(const [file,body] of files)assert((await readFile(join(root,file))).equals(Buffer.from(body)));
  for(const name of names){
    const dir=join(root,name);
    assert((await readdir(dir,{withFileTypes:true})).every(e=>e.isFile()&&files.has(name+"/"+e.name)));
    const load=createRequire(import.meta.url);
    const {caller}=load(join(dir,"shelf_caller.cjs"));
    const wx={ENV:env,APPID:pair.appid,OPENID:"offline-denied"};
    assert.equal(caller(load(join(dir,"customer.json")),{getWXContext:()=>wx},
      {environment:{WX_APPID:pair.appid,WX_OPENID:wx.OPENID}}),null);
  }
  if(mode==="prepare")return console.log("two restricted packages ready");
  stage="access";
  const [security,list,acl]=await Promise.all([api("DescribeSecurityRule",{ResourceType:"FUNCTION"}),
    cli("fn","list","--limit","100"),access()]);
  const rules=JSON.parse(security.Rule);
  assert(acl==="ADMINONLY"&&security.AclTag==="CUSTOM"&&names.every(n=>!rules[n])&&
    rules["*"].invoke.replace(/\s/g,"")==="auth!=null&&auth.loginType!='ANONYMOUS'");
  assert.equal(list.Functions.length,list.TotalCount);
  const present=n=>list.Functions.some(f=>f.FunctionName===n);
  if(mode!=="verify"){
    stage="new entry "+mode;
    assert(!present(mode));
    await cli("fn","deploy",mode,"--dir",join(root,mode),"--runtime","Nodejs20.19","--install-dependency","true");
  }
  const check=async name=>{
    if(mode==="verify")assert(present(name));
    const detail=await cli("fn","detail",name);
    assert(detail.Status==="Active"&&detail.Type==="Event"&&detail.Triggers?.length===0);
    const normalize=s=>sha(s.replaceAll("\r\n","\n").trim());
    assert.equal(normalize(detail.CodeInfo),normalize(files.get(name+"/index.js")));
    const result=await cli("fn","invoke",name,"-d",JSON.stringify({action:"list"}));
    const reply=typeof result.RetMsg==="string"?JSON.parse(result.RetMsg):result.RetMsg;
    assert(result.InvokeResult===0&&reply.denied===true);
    console.log(name,"active, entry matches, no triggers, no identity denied");
  };
  stage="postflight";
  await Promise.all((mode==="verify"?names:[mode]).map(check));
}
run().catch(e=>{console.error("stopped:",stage,e.code||e.name,e.stack?.match(/store_services\.mjs:\d+/)?.[0]);process.exitCode=1;});
