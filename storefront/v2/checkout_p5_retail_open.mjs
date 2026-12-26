// One authorized transition from the verified, locked retail packages. Never submits or publishes.
import {storeCloud} from "./checkout_p5_store_db.mjs";
import {snapshot,base} from "./checkout_p5_retail_snapshot.mjs";
import {checkBatch,scope,shelfFor,triggerName} from "./checkout_p5_retail.mjs";
import {storeShelfEntry} from "./checkout_p5_store_access.mjs";
import {path} from "./checkout_p5_notice.mjs";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {readFile,mkdir,writeFile,readdir} from "node:fs/promises";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {resolve,join} from "node:path";
import assert from "node:assert/strict";
const old=resolve("outputs/checkout_store_server01"),pick=join(old,"pickup02"),catalog=join(old,"services/shelfCustomerStore");
const names={pay:"petstar-pay-2zyv7xbn-demo-scfweb",timer:"checkoutP5CartTick01",order:"checkoutStoreOrder",catalog:"shelfCustomerStore",wish:"shelfWishStore"};
const read=async f=>JSON.parse(await readFile(f,"utf8"));
const save=(f,data)=>writeFile(f,data,{flag:"wx",mode:0o600});
const src=k=>readFile(new URL(k,import.meta.url));
const source=join(base,"stage01"),root=join(base,"open01"),ready=join(source,"offline-access");
const roles=["catalog","wish","order","pay"],mode=process.argv[2];
let stage="local";
async function run(){
  assert(["check","activate","verify"].includes(mode)&&process.argv.length===3);
  const {cli,api,pair,table,db,access}=await storeCloud();
  const {env,appid}=pair;
  const scf=(op,role,x={})=>cli("api","scf",op,"--body",JSON.stringify({Namespace:env,FunctionName:names[role],...x}));
  const version=async r=>(await scf("GetFunctionAddress",r)).CodeSha256;
  const invoke=async(r,event)=>{
    const {RetMsg}=await cli("fn","invoke",names[r],"-d",JSON.stringify(event));
    return typeof RetMsg==="string"?JSON.parse(RetMsg):RetMsg;
  };
  const previous=await read(join(pick,"pay/policy.json"));
  assert.deepEqual(pair,previous.pair);
  assert.equal((await readFile(join(base,"enabled"),"utf8")),"stage01");
  const {data,labels}=await snapshot(),{revision}=data;
  const packages={},origins={catalog:join(source,"catalog"),wish:join(old,"services",names.wish),
    order:join(source,"order"),pay:join(source,"pay03")};
  const wx={ENV:env,APPID:appid,OPENID:"offline-reviewer"},cloud={getWXContext:()=>wx};
  const ctx={environment:{WX_APPID:appid,WX_OPENID:wx.OPENID}};
  for(const r of roles){
    stage="package "+r;
    const dir=origins[r],pkg=packages[r]={};
    for(const k of await readdir(dir)){
      assert(/^[a-z0-9_.]+$/.test(k));
      if(["pair.json","original_caller.cjs"].includes(k))continue;
      const body=await readFile(join(dir,k));
      if(k==="checkout_p5_retail.mjs"){
        assert(body.equals(await readFile(join(source,"pay",k)))&&!body.includes("pickupReporter"));
      }else if(k==="host.cjs")assert(body.equals(await src("checkout_p5_store_host.cjs")));
      else if(k==="index.js"&&(r==="order"||r==="catalog"))
        assert(body.equals(await src(r==="order"?"checkout_p5_store_entry.cjs":"checkout_p5_retail_catalog.cjs")));
      else if(r==="pay"&&["index.js","package.json","scf_bootstrap"].includes(k))
        assert(body.equals(await readFile(join(pick,"pay",k))));
      else if(k.endsWith(".mjs")||["order","pay"].includes(r)&&k.endsWith(".js")||
        r==="catalog"&&k==="catalogue.cjs")assert(body.equals(await src(k==="catalogue.cjs"?"shelf_customer.cjs":k)));
      pkg[k]=body;
    }
    if(r==="catalog"||r==="wish"){
      assert.deepEqual(await read(join(dir,"pair.json")),pair);
      const cfg=JSON.parse(pkg["customer.json"]);
      assert(cfg.appid===appid&&cfg.env===env&&cfg.access==="customers");
      const file=join(ready,names[r]+".cjs");
      pkg["shelf_caller.cjs"]=await readFile(file);
      assert(pkg["shelf_caller.cjs"].equals(await src("shelf_caller.cjs")));
      const {caller}=createRequire(import.meta.url)(file);
      assert(caller(cfg,cloud,ctx)&&caller(cfg,cloud,ctx)!==pair.owner&&!caller(cfg,cloud,{}));
    }else{
      const cfg=JSON.parse(pkg["policy.json"]);
      assert(cfg.live===false&&cfg.policy.audience==="pair"&&cfg.policy.collection===table&&
        cfg.policy.maxDue===999999999&&cfg.policy.returnValidCoupons&&cfg.policy.access==="customers");
      assert.deepEqual(cfg.pair,pair);
      cfg.policy.audience="customers";
      assert.deepEqual(cfg,await read(join(ready,r+".json")));
      cfg.live=true;
      cfg.policy.reportPickup=false;
      pkg["policy.json"]=JSON.stringify(cfg);
      const batch=checkBatch(data,cfg),policy=scope(cfg,batch);
      if(r==="pay")assert.equal(cfg.url,previous.url);
      else{
        assert.deepEqual(cfg.labels,labels);
        const shelf=shelfFor(batch,cfg.labels),lookup=storeShelfEntry({policy,pair,cloud},shelf);
        assert.equal(shelf.labels.length,765);
        for(const {scene,id} of shelf.labels){
          const input={action:"lookup",scene};
          assert.deepEqual(await lookup(input,ctx),{id});
          assert.deepEqual(await lookup(input,{}),{denied:true});
        }
      }
    }
  }
  stage="cloud checks";
  const list=(await readdir(base)).includes("open01")?await readdir(root):[];
  const done=r=>list.includes(r+".json");
  if(mode==="verify")assert(roles.every(done));
  const all=[...roles,"timer"];
  const [security,routes,acl,rows,versions,details,triggers,paused]=await Promise.all([
    api("DescribeSecurityRule",{ResourceType:"FUNCTION"}),cli("gateway","route","list"),access(),
    db({find:table,filter:{kind:"order"},projection:{_id:0,"value.status":1,"value.refund.status":1},limit:4},"QUERY"),
    Promise.all(all.map(version)),Promise.all(roles.map(r=>cli("fn","detail",names[r]))),
    scf("ListTriggers","order"),db({find:table,filter:{kind:"checkout","value.paused":true},projection:{_id:0,kind:1},limit:1},"QUERY")]);
  const rules=JSON.parse(security.Rule);
  assert(acl==="ADMINONLY"&&rules[names.pay].invoke===false&&rules[names.timer].invoke===false&&
    rules.checkoutP5WechatNotice.invoke===false&&!rules[names.order]&&!rules[names.catalog]&&
    rules["*"].invoke==="auth != null && auth.loginType != 'ANONYMOUS'");
  assert(routes.length===1&&routes[0].Path===path&&routes[0].Enable&&routes[0].UpstreamResourceName==="checkoutP5WechatNotice"&&
    "https://"+routes[0].domain+path===previous.url);
  assert(!rules[names.wish]&&!paused.length);
  const t=triggers.Triggers[0],cron="0 * * * * * *";
  assert(triggers.Triggers.length===1&&t.TriggerName===triggerName&&t.Type.toLowerCase()==="timer"&&
    [1,"1","OPEN"].includes(t.Enable)&&(t.TriggerDesc===cron||JSON.parse(t.TriggerDesc).cron===cron));
  if(!done("pay"))assert(rows.length===2&&rows.every(r=>r.value.status==="paid"&&r.value.refund?.status==="refunded"));
  const live=Object.fromEntries(all.map((r,i)=>[r,versions[i]]));
  const before=done("before")?await read(join(root,"before.json")):live;
  for(const r of all){
    stage="version "+r;
    assert(live[r]&&live[r]===(done(r)?(await read(join(root,r+".json"))).version:before[r]));
    if(r!=="wish")assert.equal(before[r],(await read(join(source,(r==="pay"?"pay03":r)+".json"))).version);
    if(r==="timer")continue;
    const d=details[roles.indexOf(r)];
    assert.equal(d.Status,"Active");
    if(r!=="pay")assert.equal(d.CodeInfo.trim(),packages[r]["index.js"].toString().trim());
    if(done(r)){
      for(const [file,body] of Object.entries(packages[r]))
        assert((await readFile(join(root,r,file))).equals(Buffer.from(body)));
    }
  }
  const status=async locked=>{
    stage="runtime";
    const [pay,cat]=await Promise.all([invoke("timer",{check:"status"}),invoke("catalog",{check:"retail_locked"})]);
    assert(pay.retail&&pay.locked===locked&&pay.revision===revision&&cat.revision===revision&&cat.count===765);
    console.log("matched retail; locked:",locked,"labels:",cat.count,"minute timer: active");
  };
  await status(!done("pay"));
  if(mode==="check")return;
  if(mode==="activate"&&!done("pay")){
    if(!done("before")){
      await mkdir(root);
      await save(join(root,"before.json"),JSON.stringify(before));
    }
    const deploy=async (r,receipt=r)=>{
      if(done(receipt))return;
      stage="archive "+r;
      const files=Object.keys(packages[r]),dir=join(root,receipt);
      await mkdir(dir);
      for(const k of files)await save(join(dir,k),packages[r][k]);
      const {stdout:zip}=await promisify(execFile)(join(process.env.SystemRoot,"System32/tar.exe"),
        ["-cf","-","--format","zip","-b","1","-C",dir,...files],
        {encoding:"buffer",windowsHide:true,maxBuffer:8000000});
      const end=zip.lastIndexOf(Buffer.from("504b0506","hex"));
      assert(end>0&&zip.readUInt16LE(end+10)===files.length);
      if(r==="pay"){
        const pos=zip.lastIndexOf("scf_bootstrap")-46;
        assert.equal(zip.readUInt32LE(pos),0x02014b50);
        zip[pos+5]=3;zip.writeUInt16LE(0o100755,pos+40);
      }
      assert.equal(await version(r),live[r]);
      stage="update "+r;
      await scf("UpdateFunctionCode",r,{InstallDependency:"TRUE",ZipFile:zip.subarray(0,end+22).toString("base64")});
      for(let i=0;i<14;i++){
        await new Promise(res=>setTimeout(res,4000));
        const d=await cli("fn","detail",names[r]).catch(()=>null);
        if(d?.Status!=="Active")continue;
        const updated=await version(r);
        if(!updated||updated===live[r])continue;
        if(r!=="pay")assert.equal(d.CodeInfo.trim(),packages[r]["index.js"].toString().trim());
        await save(join(root,receipt+".json"),JSON.stringify({version:updated}));
        return console.log(r,"active");
      }
      throw Error("unconfirmed");
    };
    await Promise.all(["catalog","wish"].map(r=>deploy(r)));
    await deploy("order");
    await deploy("pay");
    await status(false);
  }
  stage="readback";
  for(const r of roles)assert.equal(await version(r),(await read(join(root,r+".json"))).version);
  assert((await invoke("order",{check:"retail_locked"})).denied===true);
  const {mchid,collection}=JSON.parse(packages.order["policy.json"]).policy;
  const id=createHash("sha256").update(JSON.stringify(["handoff",appid,mchid,env,collection,revision,
    {_action:"cart_timer",triggerName}])).digest("hex").slice(0,32);
  const checks=await db({find:table,filter:{_id:id,kind:"handoff",until:0,digest:null},projection:{_id:0,kind:1},limit:1},"QUERY");
  console.log("versions matched, shop access verified; timer handoff consumed:",checks.length===1);
}
run().catch(e=>{console.error("stopped:",stage,e.code??e.name,e.stack?.match(/retail_\w+\.mjs:\d+/)?.[0]);process.exitCode=1;});
