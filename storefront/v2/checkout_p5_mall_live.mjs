import crypto from "node:crypto";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync,readFileSync,mkdirSync,writeFileSync} from "node:fs";
import {resolve,dirname,join} from "node:path";
import {settings} from "./shelf_private.mjs";
import {cartBundle} from "./checkout_p5_cart_bundle.mjs";
import {orderDemo} from "./checkout_p4_phone.mjs";
import {integratedPhone} from "./checkout_p5_cart_phone.mjs";
const root=resolve("outputs/checkout_p5_mall01"),server=root+"/server",name="checkoutP5MallTrial";
const table="checkout_p5_cart_mall01",dir=server+"/"+name;
const json=f=>JSON.parse(readFileSync(f,"utf8"));
function save(f,v){mkdirSync(dirname(f),{recursive:true});if(existsSync(f))assert(readFileSync(f).equals(Buffer.from(v)));else writeFileSync(f,v,{flag:"wx"});}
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
 assert.equal(mode,"verify"); // Provisioned once, no restart.
 if(mode==="deploy"||mode==="build"){
   assert(!exists());
   assert.deepEqual(db({listCollections:1,filter:{name:table},nameOnly:true}),[]);
   step="package";
   const bundle=await cartBundle(),files=await integratedPhone({appid,env});
   mkdirSync(root,{recursive:true});
   for(const [key,v] of bundle)if(key.startsWith("private/")&&!/index\.mjs$|backend|notice|relay/.test(key.replace("shop_index.mjs","shop"))){
     if(key.endsWith("checkout_p5_wechat.mjs"))continue;
     save(dir+"/"+key.slice(8),key.endsWith("cart_pay.mjs")?`
export function cartPayChannel(policy,payment){
 let r;
 return {...payment,start:async()=>null,refund:async x=>{r=x;return null},refundQuery:async ref=>({
   transaction_id:r.transaction_id,out_trade_no:r.orderId,out_refund_no:ref,refund_id:"R"+ref,
   channel:"ORIGINAL",status:"SUCCESS",amount:{currency:"CNY",total:r.amount,payer_total:r.amount,refund:r.amount,payer_refund:r.amount}
 })};
}`:v);
   }
   save(dir+"/index.js",readFileSync(new URL("checkout_p5_mall_trial.cjs",import.meta.url)));
   save(dir+"/package.json",JSON.stringify({name:"centertrial",private:true,main:"index.js",dependencies:{"wx-server-sdk":"3.0.1"},overrides:{sax:"1.8.1"}}));
   save(server+"/cloudbaserc.json",JSON.stringify({envId:env,functionRoot:".",functions:[{name,timeout:15,runtime:"Nodejs20.19",handler:"index.main"}]}));
   const phone=root+"/phone/";
   const sample={};
   new Function("module",files.get("mini/sample.js"))(sample);
   const rows=Array.from({length:10},(_,i)=>sample.exports.find("p-"+String(i+1).padStart(39,"0")))
    .filter(x=>x.originalPrice&&x.shelf).map(({id,name,category,spec,code,shelf,originalPrice,discountPrice,quantity},rank)=>{
      const thumb=crypto.createHash("sha256").update(id).digest("hex");
      return {id,name,category,spec,code,shelf,originalPrice,discountPrice,quantity,rank,thumb,gallery:[thumb],group:null,single:true,brand:"样例",paths:[category]};
    });
   save(dir+"/catalog.json",JSON.stringify({version:1,date:"2026-12-23",tree:[...new Set(rows.map(r=>r.category))].map(c=>[c,[]]),rows}));
   for(let [k,v] of files){
     if(k==="mini/checkout_p5_cashier.js")v='exports.cashier=({order})=>async()=>{await order("start");return order("check")};';
     if(k==="mini/desk.js")v=v.slice(0,v.indexOf("if(!initialized)"))+'throw Error("本次不开放代选");};';
     if(k==="mini/pages/workbench.wxml")v=v.replace('<button bindtap="pick">代客选货</button>',"");
     if(k==="mini/app.json"){const a=JSON.parse(v);a.window.navigationBarTitleText="模拟商城 · 不扣款";v=JSON.stringify(a)}
     if(k.endsWith(".js")||k.endsWith(".wxml")){
       v=String(v).replaceAll("checkoutP5CartOrder",name).replaceAll("p4:cloud-demo","mall01:mock")
       .replaceAll("微信支付","模拟付款").replaceAll("去结算 ·","模拟结算 ·").replaceAll("原路退回","模拟退回")
       .replaceAll("整单退款","模拟退款").replaceAll("确认已交货","模拟已交货").replaceAll("到店自提 · 北京时间","模拟验收 · 不扣款、不交付")
       .replaceAll("宠速星 · 店主工作台","模拟工作台 · 不扣款");
       if(k.endsWith(".js")){new Function(v);assert(!/requestPayment|checkoutP4PickTrial|checkoutP5WechatOrder/.test(v));}
     }
     save(phone+k,v);
   }
   step="package check";
   await import((await import("node:url")).pathToFileURL(dir+"/checkout_p5_cart_order.mjs"));
   for(const f of ["pages/orders","cart_service","order_view"])new Function(readFileSync(phone+"mini/"+f+".js","utf8"));
   if(mode==="build")process.exit(0);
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
}catch(e){console.error("stopped:",step,e.name,e.stack.match(/mall_live.mjs:\d+/)?.[0]);process.exitCode=1;}
