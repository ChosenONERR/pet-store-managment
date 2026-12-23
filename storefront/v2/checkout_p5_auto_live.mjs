import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,mkdirSync,writeFileSync} from "node:fs";
import {resolve,dirname,join} from "node:path";
import {settings} from "./shelf_private.mjs";
import {cartBundle} from "./checkout_p5_cart_bundle.mjs";
const root=resolve("outputs/checkout_p5_auto01/revised"),server=root+"/server",name="checkoutP5AutoTrial";
const table="checkout_p5_cart_auto01",dir=server+"/"+name;
const json=f=>JSON.parse(readFileSync(f,"utf8"));
function save(f,v){mkdirSync(dirname(f),{recursive:true});writeFileSync(f,v,{flag:"wx"});}
let step="settings";
try{
 const {env,appid}=await settings();
 const bin=execFileSync("cmd.exe",["/d","/c","npm.cmd exec --offline --yes --package=@cloudbase/cli@3.10.1 -- where.exe tcb"],{windowsHide:true,stdio:"pipe"}).toString().split(/\r?\n/)[0];
 const cli=join(dirname(bin),"../@cloudbase/cli");
 assert(json(cli+"/package.json").version==="3.10.1");
 function call(...args){
   const r=JSON.parse(execFileSync(process.execPath,[cli+"/bin/tcb",...args,"--env-id",env,"--json"],
     {cwd:args[1]==="deploy"?server:undefined,windowsHide:true,stdio:"pipe",timeout:120000,maxBuffer:8000000}));
   assert(r.success!==false&&!r.error);
   const data=r.data?.Response??r.data??r;
   assert(!data.Error);
   return data;
 }
 const api=(a,o)=>call("api","tcb",a,"--body",JSON.stringify({EnvId:env,...o}));
 const db=c=>call("db","nosql","execute","--command",JSON.stringify([{TableName:table,CommandType:c.find?"QUERY":"COMMAND",Command:JSON.stringify(c)}])).results[0];
 const acl=()=>api("DescribeDatabaseACL",{CollectionName:table}).AclTag;
 function exists(){
   const r=call("fn","list","--limit","100");
   assert.equal(r.TotalCount,r.Functions.length);
   return r.Functions.some(f=>f.FunctionName===name);
 }
 step="preflight";
 const security=api("DescribeSecurityRule",{ResourceType:"FUNCTION"});
 const rules=JSON.parse(security.Rule);
 assert(security.AclTag==="CUSTOM"&&!rules[name]&&rules["*"].invoke.replace(/\s/g,"")==="auth!=null&&auth.loginType!='ANONYMOUS'");
 const mode=process.argv[2];
 assert.equal(mode,"verify"); // Single batch, no restart.
 if(mode==="deploy"){
   assert(!exists());
   assert.deepEqual(db({listCollections:1,filter:{name:table},nameOnly:true}),[]);
   step="package";
   const bundle=await cartBundle();
   mkdirSync(root);
   for(const [key,v] of bundle)if(key.startsWith("private/")&&!/index\.mjs$|backend|notice|relay/.test(key.replace("shop_index.mjs","shop"))){
     if(key.endsWith("checkout_p5_wechat.mjs"))continue;
     save(dir+"/"+key.slice(8),key.endsWith("cart_pay.mjs")?`
export function cartPayChannel({appid,mchid},{members,ids,first,log}){
 const closed=new Set();
 return {enabled:()=>false,close:async id=>{log.push("close"+ids.indexOf(id));closed.add(id)},query:async id=>{
 const i=ids.indexOf(id);
 log.push("query"+i);
 if(i===2&&Date.now()-first<45000)return null;
 const base={appid,mchid,out_trade_no:id};
 if(i===0)return {...base,trade_state:closed.has(id)?"CLOSED":"NOTPAY"};
 return {...base,trade_state:"SUCCESS",transaction_id:"mock"+i,trade_type:"JSAPI",payer:{openid:members[i]},
 amount:{currency:"CNY",payer_currency:"CNY",total:8800,payer_total:8800}};
 }};
}`:v);
   }
   save(dir+"/index.js",readFileSync(new URL("checkout_p5_auto_trial.cjs",import.meta.url)));
   save(dir+"/package.json",JSON.stringify({name:"centertrial",private:true,main:"index.js",dependencies:{"wx-server-sdk":"3.0.1"},overrides:{sax:"1.8.1"}}));
   save(server+"/cloudbaserc.json",JSON.stringify({envId:env,functionRoot:".",functions:[{name,timeout:15,runtime:"Nodejs20.19",handler:"index.main"}]}));
   await import((await import("node:url")).pathToFileURL(dir+"/checkout_p5_cart_order.mjs"));
   new Function(readFileSync(dir+"/index.js","utf8"));
   step="create";
   db({create:table});
   step="acl";
   if(acl()!=="ADMINONLY")api("ModifyDatabaseACL",{CollectionName:table,AclTag:"ADMINONLY"});
   assert.equal(acl(),"ADMINONLY");
   assert(!exists());
   step="index";
   const fields=JSON.parse(bundle.get("manifest.json")).requiredAscendingIndex;
   db({createIndexes:table,indexes:[{name:"cart_pending_due",key:Object.fromEntries(fields.map(k=>[k,1]))}]});
   assert(db({listIndexes:table,cursor:{}}).some(i=>i.name==="cart_pending_due"));
   step="deploy";
   const start=Date.now(),names=[0,1].map(()=> "Auto"+crypto.randomUUID().replaceAll("-","").slice(0,22));
   save(dir+"/policy.json",JSON.stringify({env,start,names}));
   call("fn","deploy",name,"--dir",dir,"--runtime","Nodejs20.19","--install-dependency","true");
   step="trigger";
   const groups=new Map();
   for(let i=0;i<6;i++){
    const d=new Date((Math.ceil((Date.now()+15000)/60000)+i)*60000+28800000);
    const key=[d.getUTCHours(),d.getUTCDate(),d.getUTCMonth()+1,"*",d.getUTCFullYear()].join(" ");
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key).push(d.getUTCMinutes());
   }
   let j=0;
   for(const [k,m] of groups){
    const cron="0 "+m[0]+(m.length>1?"-"+m.at(-1):"")+" "+k;
    call("api","scf","CreateTrigger","--body",JSON.stringify({Namespace:env,FunctionName:name,Type:"timer",TriggerName:names[j++],TriggerDesc:cron,Enable:"OPEN"}));
    console.log(cron);
   }
 }
 step="audit";
 assert(acl()==="ADMINONLY");
 const rows=db({find:table,filter:{kind:"beat"},limit:10});
 const num=x=>Number(x?.$numberDouble??x?.$numberLong??x?.$numberInt??x);
 const local=t=>new Date(t+28800000).toISOString().slice(0,19);
 console.log("Beijing stop",local(json(dir+"/policy.json").start+7170000));
 for(const r of rows)console.log(local(num(r.at)),r.states.join(","),r.log.join(","),num(r.summary.failed));
}catch{console.error("stopped:",step);process.exitCode=1;}
