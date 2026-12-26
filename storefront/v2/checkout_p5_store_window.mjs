// One batch only. No fallback, upsert, clock reset, payment, coupon or refund command.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {execFile} from "node:child_process";
import {createHash} from "node:crypto";
import {promisify} from "node:util";
import {storeCloud} from "./checkout_p5_store_db.mjs";
import {verifiedShelf} from "./checkout_p5_store.mjs";
import {centPolicy} from "./checkout_p5_store_cent.mjs";
import {path} from "./checkout_p5_notice.mjs";

import {checkUnused,trigger,phone,earliest as start} from "./checkout_p5_store_pickup.mjs";
const end=start+7200000;
const cron="0 0-59 1-2 24 12 * 2026";
const timer="checkoutP5CartTick01",pay="petstar-pay-2zyv7xbn-demo-scfweb";
const base="outputs/checkout_store_server01/";
const json=async file=>JSON.parse(await readFile(base+file,"utf8"));
const mode=process.argv[2];
let stage="arguments";
async function run(){
  assert(process.argv.length===4&&process.argv[3]==="pickup02"&&["plan","schedule","open","verify"].includes(mode));
  const onTime=()=>assert(Date.now()>=start-(mode==="open"?0:10*60000)&&Date.now()<start+15*60000);
  if(mode==="schedule"||mode==="open")onTime();
  stage="phone";
  for(const script of ["store_guard","release_check"])
    await promisify(execFile)(process.execPath,["storefront/v2/checkout_p5_"+script+".mjs",phone],{windowsHide:true});
  stage="packages";
  const {cli,api,db,pair,table,access}=await storeCloud();
  const {env}=pair;
  const cfg=await json("checkoutStoreOrder/policy.json");
  const {policy,shelf}=cfg;
  assert.deepEqual(shelf,await verifiedShelf());
  assert.deepEqual(pair,cfg.pair);
  assert(policy.env===env&&policy.appid===pair.appid&&policy.shopOwner===pair.owner&&policy.collection===table);
  const merchant=await json("pickup02/pay/policy.json");
  assert.deepEqual(merchant,{...cfg,url:merchant.url});
  assert.deepEqual(await json("pickup02/timer/policy.json"),policy);
  const terms=centPolicy(policy,shelf,start,2).ticketCampaign.terms;
  assert(terms.min===994&&terms.value===993&&terms.end===end);
  const record={_id:"storeWindow02",kind:"window",revision:policy.revision,start,maxDue:1,enabled:true,pickupAllowed:true};
  const describe=()=>cli("fn","detail",timer);
  const scf=(op,name,fields={})=>cli("api","scf",op,"--body",JSON.stringify({Namespace:env,FunctionName:name,...fields}));
  const version=async (name,role)=>{
    const expected=await json("pickup02/"+role+".json");
    assert(expected.version&&(await scf("GetFunctionAddress",name)).CodeSha256===expected.version);
  };
  const readWindow=()=>db({find:table,filter:{_id:record._id},limit:1},"QUERY");
  const unused=()=>checkUnused(db,policy);
  stage="private checks";
  const [security,acl,routes,fn]=await Promise.all([
    api("DescribeSecurityRule",{ResourceType:"FUNCTION"}),access(),cli("gateway","route","list"),
    describe(),version(pay,"pay"),version(timer,"timer")]);
  const rules=JSON.parse(security.Rule);
  assert(acl==="ADMINONLY"&&security.AclTag==="CUSTOM"&&[timer,pay,"checkoutP5WechatNotice"].every(n=>rules[n].invoke===false));
  assert(routes.length===1&&routes[0].Enable&&routes[0].Path===path&&routes[0].UpstreamResourceName==="checkoutP5WechatNotice"&&
    "https://"+routes[0].domain+path===merchant.url);
  assert(fn.Status==="Active"&&fn.CodeInfo.trim()===(await readFile(base+"pickup02/timer/index.js","utf8")).trim());
  const match=detail=>detail.Triggers.filter(t=>t.TriggerName===trigger);
  const scheduled=detail=>{
    const list=match(detail);
    assert(list.length===1&&list[0].Type==="timer"&&JSON.parse(list[0].TriggerDesc).cron===cron);
  };
  const probe=async()=>{
    const result=await cli("fn","invoke",timer,"-d",JSON.stringify({Type:"Timer",TriggerName:trigger,checkOnly:true}));
    assert(result.InvokeResult===0);
    const status=typeof result.RetMsg==="string"?JSON.parse(result.RetMsg):result.RetMsg;
    assert(typeof status.locked==="boolean"&&status.pickupAllowed===!status.locked);
    return status.locked;
  };
  const verifyRecord=async()=>{
    const rows=await readWindow();
    assert.equal(rows.length,1);
    const num=n=>Number(n?.$numberLong??n?.$numberInt??n?.$numberDouble??n);
    const row=rows[0];
    assert.deepEqual({...row,start:num(row.start),maxDue:num(row.maxDue)},record);
    assert.equal(await probe(),false);
    console.log("window 02 verified; pickup enabled; one cent only; no transaction requested");
  };
  stage="trigger check";
  if(mode==="open"||mode==="verify"){
    scheduled(fn);
    const triggers=await scf("ListTriggers",timer,{Limit:100});
    scheduled(triggers);
    assert.equal(match(triggers)[0].Enable,1);
  }
  if(mode==="verify"){
    stage="read window";
    await verifyRecord();
    stage="timer handoff";
    assert(Date.now()>=start&&Date.now()<end-16*60000);
    // A checkOnly probe never creates this entry. Check only the timer's
    // consumed handoff, not customer requests or payment/order contents.
    const payload={_action:"cart_timer",triggerName:trigger};
    const key=createHash("sha256").update(JSON.stringify(["handoff",policy.appid,policy.mchid,
      env,table,policy.revision,payload])).digest("hex").slice(0,32);
    const rows=await db({find:table,filter:{_id:key,kind:"handoff",digest:null,until:0},
      projection:{kind:1,_id:0},limit:1},"QUERY");
    assert.deepEqual(rows,[{kind:"handoff"}]);
    return console.log("private service consumed timer handoff");
  }
  await unused();
  assert.deepEqual(await readWindow(),[]);
  assert.equal(await probe(),true);
  if(mode==="plan"||mode==="schedule"){
    assert.equal(match(fn).length,0);
    if(mode==="plan")return console.log("plan verified: 01:00-03:00 Beijing, no changes");
    stage="single timer";
    onTime();
    try{
      await scf("CreateTrigger",timer,{Type:"timer",TriggerName:trigger,TriggerDesc:cron,Enable:"OPEN"});
    }catch(e){
      const raw=String(e.stdout||"")+" "+String(e.stderr||"");
      const reason=raw.match(/(?:LimitExceeded|ResourceInsufficient|InvalidParameter|ResourceLimitExceeded|FailedOperation|UnauthorizedOperation|ResourceInUse)[A-Za-z0-9.]{0,70}/i);
      console.error("schedule refused:",reason?.[0]||(/上限|额度|超过|quota|limit exceeded/i.test(raw)?"quota":"unknown"));
      throw e;
    }
    stage="timer readback";
    const after=await describe();
    scheduled(after);
    assert(fn.Triggers.every(t=>after.Triggers.some(x=>x.TriggerName===t.TriggerName&&x.TriggerDesc===t.TriggerDesc)));
    return console.log("bounded trigger verified, previous triggers retained");
  }
  stage="single insert";
  await unused();
  onTime();
  await db({insert:table,documents:[record]},"INSERT");
  stage="read window";
  await verifyRecord();
}
run().catch(e=>{console.error("stopped:",stage,e.code??e.name,e.stack?.match(/store_window\.mjs:\d+/)?.[0]);process.exitCode=1;});
