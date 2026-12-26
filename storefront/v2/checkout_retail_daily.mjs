// Opt-in only. Run from the private shelf checkout after an approved rollout.
import {readFile,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import assert from "node:assert/strict";
const state="D:/PetstarData/state";
const roles={pay:"petstar-pay-2zyv7xbn-demo-scfweb",timer:"checkoutP5CartTick01"};
const day=t=>new Date(t+28800000).toISOString().slice(0,10);
const ms=86400000;
const validDate=d=>typeof d==="string"&&/^\d{4}-\d\d-\d\d$/.test(d)&&
  Number.isFinite(Date.parse(d))&&day(Date.parse(d))===d;
const file=date=>join(state,"wechat_bill_"+date+".json");
async function read(path){
  try{return JSON.parse((await readFile(path,"utf8")).replace(/^\uFEFF/,""));}
  catch(e){if(e.code!=="ENOENT")throw e;}
}
function summary(r,date){
  const {ok,count,paidFen,refundedFen}=r;
  assert(ok===true&&r.date===date&&[count,paidFen,refundedFen].every(n=>Number.isSafeInteger(n)&&n>=0));
  assert(count===0?paidFen===0&&refundedFen===0:paidFen+refundedFen>=count);
  return {ok,date,count,paidFen,refundedFen};
}
export async function runDays({start,now,load,save,invoke}){
  assert(validDate(start)&&start>="2026-12-25"&&start<=day(now));
  const hour=new Date(now+28800000).getUTCHours();
  if(hour<11||hour>23)return {off:true};
  const due=[],issues=[];
  for(let t=Date.parse(start);day(t)<day(now);t+=ms){
    const date=day(t);
    try{
      const receipt=await load(date);
      if(receipt!==undefined){summary(receipt,date);continue;}
    }catch{issues.push({date,stage:"receipt"});continue;}
    if(date<day(now-60*ms))issues.push({date,stage:"expired"});
    else due.push(date);
  }
  // Give yesterday priority and rotate old gaps so one mismatch cannot block others.
  const dates=due.length?[due.pop()]:[];
  if(due.length)dates.push(due[(Math.floor((now+28800000)/ms)*13+hour-11)%due.length]);
  for(const date of dates){
    try{
      const r=await invoke(date);
      if(r?.ok!==true){
        const stage=["not_due","missing","creating","request","orders","original","checksum","format","compare","download"].includes(r?.stage)?r.stage:"service";
        issues.push({date,stage});
        continue;
      }
      const expected=summary(r,date);
      await save(date,expected);
      assert.deepEqual(summary(await load(date),date),expected);
    }catch{issues.push({date,stage:"service"});}
  }
  return {checked:dates.length,issues,pending:Math.max(0,due.length-1)};
}

export async function connect(config){
  const {storeCloud}=await import("./checkout_p5_store_db.mjs");
  const {cli,api,pair,table}=await storeCloud();
  assert(table==="checkout_p5_cart_store01"&&pair.env===config.env);
  const rules=JSON.parse((await api("DescribeSecurityRule",{ResourceType:"FUNCTION"})).Rule);
  await Promise.all(Object.entries(roles).map(async([role,name])=>{
    assert(rules[name].invoke===false&&typeof config[role]==="string"&&config[role]);
    const r=await cli("api","scf","GetFunctionAddress","--body",JSON.stringify({Namespace:pair.env,FunctionName:name}));
    assert.equal(r.CodeSha256,config[role]);
  }));
  return async date=>{
    const {RetMsg}=await cli("fn","invoke",roles.timer,"-d",JSON.stringify({check:"daily_bill",date}));
    return typeof RetMsg==="string"?JSON.parse(RetMsg):RetMsg;
  };
}
async function main(){
  assert(process.argv.length===2&&resolve(".").toLowerCase()===resolve(fileURLToPath(new URL("../../",import.meta.url))).toLowerCase());
  const config=await read("outputs/checkout_store_retail01/daily_bill.json");
  if(config===undefined)return {off:true};
  assert(config?.approved===true);
  let service;
  return runDays({start:config.start,now:Date.now(),load:d=>read(file(d)),
    save:(d,r)=>writeFile(file(d),JSON.stringify(r),{flag:"wx",mode:0o600}),
    invoke:async date=>(await (service??=connect(config)))(date)});
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url)
  main().then(r=>console.log(JSON.stringify(r))).catch(()=>{console.error("daily bill unavailable");process.exitCode=1;});
