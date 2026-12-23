import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,mkdirSync,writeFileSync} from "node:fs";
import {resolve,dirname,join} from "node:path";
import {settings} from "./shelf_private.mjs";
import {cartBundle} from "./checkout_p5_cart_bundle.mjs";
import {orderDemo} from "./checkout_p4_phone.mjs";
import {installCartCheckout} from "./checkout_p5_cart_phone.mjs";
const root=resolve("outputs/checkout_p5_center01"),server=root+"/server",name="checkoutP5CenterTrial";
const table="checkout_p5_cart_center01",dir=server+"/"+name;
const json=f=>JSON.parse(readFileSync(f,"utf8"));
function save(f,v){mkdirSync(dirname(f),{recursive:true});writeFileSync(f,v,{flag:"wx"});}
let step="settings";
try{
 const {env,appid,member:owner}=await settings();
 const p=json("outputs/checkout_p4_live02/server/functions/checkoutP4PickTrial/policy.json");
 assert(p.env===env&&p.appid===appid&&owner===p.owner&&/^[a-f0-9]{64}$/.test(p.guest)&&/^[a-f0-9]{32}$/.test(p.identityBatch));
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
 const db=c=>call("db","nosql","execute","--command",JSON.stringify([{TableName:table,CommandType:"COMMAND",Command:JSON.stringify(c)}])).results[0];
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
 assert.equal(mode,"verify"); // Batch 01 deployed; retain provisioning for audit only.
 if(mode==="deploy"){
   assert(!exists());
   assert.deepEqual(db({listCollections:1,filter:{name:table},nameOnly:true}),[]);
   step="package";
   const bundle=await cartBundle(),files=await installCartCheckout(await orderDemo(),{env});
   mkdirSync(root);
   for(const [key,v] of bundle)if(key.startsWith("private/")&&key!=="private/index.mjs"&&!/backend|notice|relay/.test(key))save(dir+"/"+key.slice(8),v);
   save(dir+"/index.js",readFileSync(new URL("checkout_p5_center_trial.cjs",import.meta.url)));
   save(dir+"/package.json",JSON.stringify({name:"centertrial",private:true,main:"index.js",dependencies:{"wx-server-sdk":"3.0.1"},overrides:{sax:"1.8.1"}}));
   save(server+"/cloudbaserc.json",JSON.stringify({envId:env,functionRoot:".",functions:[{name,timeout:15,runtime:"Nodejs20.19",handler:"index.main"}]}));
   const phone=root+"/phone/";
   save(phone+"project.config.json",JSON.stringify({appid,compileType:"miniprogram",miniprogramRoot:"mini/",libVersion:"3.15.2",projectname:"P5Center01",setting:{es6:true}}));
   save(phone+"mini/app.js","App({});");
   save(phone+"mini/app.json",JSON.stringify({pages:["pages/orders"],window:{navigationBarBackgroundColor:"#ffcd28"}}));
   for(const ext of ["js","json","wxss","wxml"]){
     const k="mini/pages/orders."+ext;
     save(phone+k,files.get(k).replace("到店自提 · 北京时间","模拟验收 · 不扣款、不交付 · 北京时间").replace("确认已交货","模拟确认交货").replace("确认已交货？","模拟确认交货？").replace("请核对顾客订单和商品，交货后再确认。","仅测试，不实际交货。"));
   }
   const view=files.get("mini/order_view.js");
   save(phone+"mini/order_view.js",view.slice(view.indexOf("const price="),view.indexOf("const remaining="))+"module.exports={receipt};");
   save(phone+"mini/cart_service.js",files.get("mini/cart_service.js").replace("checkoutP5CartOrder",name).replace('["preview","submit","resolve",','['));
   step="create";
   db({create:table});
   step="acl";
   if(acl()!=="ADMINONLY")api("ModifyDatabaseACL",{CollectionName:table,AclTag:"ADMINONLY"});
   assert.equal(acl(),"ADMINONLY");
   assert(!exists());
   step="deploy";
   save(dir+"/policy.json",JSON.stringify({env,appid,owner,guest:p.guest,identityBatch:p.identityBatch,start:Date.now()}));
   call("fn","deploy",name,"--dir",dir,"--runtime","Nodejs20.19","--install-dependency","true");
 }
 assert(["deploy","verify"].includes(mode));
 step="verify";
 assert(exists()&&acl()==="ADMINONLY");
 const start=json(dir+"/policy.json").start;
 console.log("isolated function and ACL checked; Beijing stop",new Date(start+7180000+28800000).toISOString().slice(0,19));
}catch{console.error("stopped:",step);process.exitCode=1;}
