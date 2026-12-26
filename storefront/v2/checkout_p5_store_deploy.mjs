// One new client-facing function only. No merchant configuration, seed, trigger or payment.
import assert from "node:assert/strict";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {resolve,join} from "node:path";
import {storeCloud} from "./checkout_p5_store_db.mjs";
import {verifiedShelf} from "./checkout_p5_store.mjs";
import {cartBundle} from "./checkout_p5_cart_bundle.mjs";
import {path} from "./checkout_p5_notice.mjs";
import {createRequire} from "node:module";
const name="checkoutStoreOrder",pay="petstar-pay-2zyv7xbn-demo-scfweb",notice="checkoutP5WechatNotice";
const root=resolve("outputs/checkout_store_server01"),dir=join(root,name);
const json=async file=>JSON.parse(await readFile(file,"utf8"));
const mode=process.argv[2];
let stage="binding";
async function run(){
  assert(["inspect","deploy","verify"].includes(mode));
  const {cli,api,access,pair,table}=await storeCloud();
  const {env,appid,owner}=pair;
  const batch="outputs/checkout_p5_centmall01/";
  const state=await json(batch+"state.json");
  assert(state.owner===owner&&/^\d{10}$/.test(state.mchid));
  const inventory=async()=> {
    const list=await cli("fn","list","--limit","100");
    assert.equal(list.TotalCount,list.Functions.length);
    return list.Functions.some(x=>x.FunctionName===name);
  };
  stage="cloud preflight";
  const [security,routes,acl,exists,version]=await Promise.all([
    api("DescribeSecurityRule",{ResourceType:"FUNCTION"}),cli("gateway","route","list"),access(),inventory(),
    cli("api","scf","GetFunctionAddress","--body",JSON.stringify({Namespace:env,FunctionName:pay}))]);
  assert.equal(acl,"ADMINONLY");
  stage="permission";
  const rules=JSON.parse(security.Rule);
  assert(security.AclTag==="CUSTOM"&&rules[pay].invoke===false&&rules[notice].invoke===false&&!rules[name]&&
    rules["*"].invoke.replace(/\s/g,"")==="auth!=null&&auth.loginType!='ANONYMOUS'");
  stage="notice route";
  assert(routes.length===1&&routes[0].Enable&&routes[0].Path===path&&routes[0].UpstreamResourceName===notice&&
    state.url==="https://"+routes[0].domain+path);
  stage="private service check";
  const receipt=mode==="verify"?await json(join(root,"merchant/pay.json")):await json(batch+"pay.json");
  assert.equal(version.CodeSha256,receipt.version);
  console.log("private version and route match; order endpoint exists:",exists);
  if(mode==="inspect")return;
  if(mode==="deploy"){
    assert(!exists);
    stage="catalog";
    const shelf=await verifiedShelf();
    assert(Date.now()>=shelf.updatedAt&&Date.now()-shelf.updatedAt<30*3600000);
    const policy={appid,env,access:"customers",shopOwner:owner,collection:table,mchid:state.mchid,
      updatedAt:shelf.updatedAt,revision:shelf.revision,maxAge:30*3600000};
    stage="exclusive local package";
    await mkdir(root);
    await mkdir(dir);
    const save=(file,data)=>writeFile(join(dir,file),data,{flag:"wx",mode:0o600});
    for(const [k,v] of await cartBundle())if(k.startsWith("private/")&&!k.endsWith("index.mjs")||k==="private/shop_index.mjs")
      await save(k.slice(8),v);
    for(const file of ["checkout_p5_store_pick.mjs","checkout_p5_store_access.mjs","checkout_p5_store_entry.cjs"])
      await save(file.endsWith("cjs")?"index.js":file,await readFile(new URL(file,import.meta.url)));
    await save("package.json",await readFile("outputs/checkout_p5_restricted/tick/package.json"));
    await save("policy.json",JSON.stringify({policy,pair,shelf}));
    await writeFile(join(root,"cloudbaserc.json"),JSON.stringify({envId:env,functionRoot:".",functions:[
      {name,timeout:25,runtime:"Nodejs20.19",handler:"index.main"}]}),{flag:"wx"});
    stage="offline smoke";
    const entry=createRequire(import.meta.url)(join(dir,"index.js"));
    const cloud={getWXContext:()=>({ENV:env,APPID:appid,OPENID:"unauthorized"})};
    const run=await entry.bind({cloud,policy,pair,shelf});
    assert.equal((await run({action:"lookup",scene:shelf.labels[0].scene},
      {environment:{WX_APPID:appid,WX_OPENID:"unauthorized"}})).denied,true);
    stage="deploy";
    assert(!await inventory());
    await cli("fn","deploy",name,"--dir",dir,"--runtime","Nodejs20.19","--install-dependency","true");
  }
  stage="postflight";
  assert(await inventory());
  const detail=await cli("fn","detail",name);
  assert.equal(detail.Status,"Active");
  assert(!detail.Triggers?.length);
  if(mode==="verify"){
    stage="order entry and shelf";
    const source=await readFile(new URL("checkout_p5_store_entry.cjs",import.meta.url),"utf8");
    const normalize=s=>s.replaceAll("\r\n","\n").trim();
    assert.equal(normalize(detail.CodeInfo),normalize(source));
    assert.equal(normalize(await readFile(join(dir,"index.js"),"utf8")),normalize(source));
    const shelf=await verifiedShelf();
    const policy={appid,env,access:"customers",shopOwner:owner,collection:table,mchid:state.mchid,
      updatedAt:shelf.updatedAt,revision:shelf.revision,maxAge:30*3600000};
    assert.deepEqual(await json(join(dir,"policy.json")),{policy,pair,shelf});
    const merchant=await json(join(root,"merchant/pay/policy.json"));
    assert.deepEqual(merchant,{policy,pair,shelf,url:state.url});
    assert.deepEqual(await json(join(root,"merchant/timer/policy.json")),policy);
    console.log("cloud order entry matches source; local order, payment and timer policies match current shelf");
  }
  stage="unauthenticated access";
  for(const action of ["myOrders","lookup","assist"]){
    const reply=await cli("fn","invoke",name,"-d",JSON.stringify({action,offset:0,scene:"t2_"+"x".repeat(20),op:"history",fields:{}}));
    const result=typeof reply.RetMsg==="string"?JSON.parse(reply.RetMsg):reply.RetMsg;
    assert.equal(result.denied,true);
  }
  console.log("new entry active; no triggers; unauthenticated calls denied; no payment activation");
}
run().catch(()=>{console.error("stopped:",stage);process.exitCode=1;});
