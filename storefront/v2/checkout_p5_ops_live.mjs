import crypto from "node:crypto";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {existsSync,readFileSync,mkdirSync,writeFileSync} from "node:fs";
import {resolve,dirname,join} from "node:path";
import {settings} from "./shelf_private.mjs";
import {cartBundle} from "./checkout_p5_cart_bundle.mjs";
import {cloudCatalog,sha} from "./cloud_catalog.mjs";
import {integratedPhone} from "./checkout_p5_cart_phone.mjs";
const root=resolve("outputs/checkout_p5_ops01"),server=root+"/server",name="checkoutP5OpsTrial";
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
 assert.equal(mode,"verify"); // One provision only; no restart.
 if(mode==="deploy"||mode==="build"){
   assert(!exists());
   assert.equal(acl(),"ADMINONLY");
   const found=call("db","nosql","execute","--command",JSON.stringify([{TableName:table,CommandType:"QUERY",
     Command:JSON.stringify({find:table,filter:{"value.mchid":"0000000006"},limit:1,projection:{_id:1}})}])).results[0];
   assert.deepEqual(found,[]);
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
   save(dir+"/index.js",readFileSync(new URL("checkout_p5_ops_trial.cjs",import.meta.url)));
   save(dir+"/package.json",JSON.stringify({name:"centertrial",private:true,main:"index.js",dependencies:{"wx-server-sdk":"3.0.1"},overrides:{sax:"1.8.1"}}));
   save(server+"/cloudbaserc.json",JSON.stringify({envId:env,functionRoot:".",functions:[{name,timeout:15,runtime:"Nodejs20.19",handler:"index.main"}]}));
   const phone=root+"/phone/";
   const batch="outputs/xingban_shelf_private/batches/1797964205889-3a35aec3c27b493f82ce4d8ffa910194";
   const raw=readFileSync(batch+"/catalog.json");
   assert.equal(sha(raw),json(batch+"/receipt.json").revision);
   const snapshot=JSON.parse(raw);
   const rows=snapshot.rows.filter(x=>x.code!=="5053"||x.name.includes("提摩西草"));
   assert.equal(rows.filter(x=>x.code==="5053").length,1);
   const groups=new Map();
   for(const r of rows){
     if(r.group){
       if(!groups.has(r.group))groups.set(r.group,r.id);
       r.group=groups.get(r.group);
     }
     r.quantity=Math.min(r.quantity,Math.max(10,r.minimum||1));
   }
   const catalog={...snapshot,rows};
   cloudCatalog(catalog);
   const products=rows.map(({id,name,code,category,shelf,spec,originalPrice,discountPrice,quantity,minimum,stripsPerBox})=>
     ({id,name,code:code||"",category,shelf,spec,originalPrice,discountPrice,quantity,minimum:minimum||1,stripsPerBox,
       inStock:quantity>0,shortStock:quantity>0&&quantity<(minimum||1),icon:"🐾",thumb:null}));
   assert(Buffer.byteLength(JSON.stringify(products))<800000);
   save(dir+"/catalog.json",JSON.stringify(catalog));
   save(dir+"/products.json",JSON.stringify(products));
   const fixture=files.get("mini/sample.js");
   files.set("mini/sample.js",`const products=[],categories=[];
function load(items){
  products.splice(0,products.length,...items);
  categories.splice(0,categories.length,...new Set(items.map(x=>x.category)));
}
`+fixture.slice(fixture.indexOf("function find(")).replace("module.exports = {","module.exports = { load,").replaceAll("offset + 5","offset + 15"));
   files.set("mini/pages/ops.js",`Page({
     data:{msg:"核对验收身份…"},
     onLoad(){this.enter();},
     async enter(){
       if(this.busy)return;
       this.busy=true;
       try{
         const r=await require("../cart_service")("opsCatalog",{});
         if(!r.products?.length)throw Error();
         require("../sample").load(r.products);
         wx.switchTab({url:"/pages/home"});
       }catch{this.setData({msg:"请确认使用原验收微信、网络正常且在两小时内"});}
       finally{this.busy=false;}
     }
   });`);
   files.set("mini/pages/ops.wxml",'<view style="padding:160rpx 36rpx;text-align:center">营业保障验收 · 模拟付款，不扣款<view style="margin:40rpx">{{msg}}</view><button bindtap="enter">重新核对</button></view>');
   files.set("mini/cart_service.js",files.get("mini/cart_service.js").replace('!switchOrder&&!campaign','action!=="opsCatalog"&&!switchOrder&&!campaign')
    .replace('const data=switchOrder?', 'const data=action==="opsCatalog"?{action}:switchOrder?')
    .replace('!result||result.denied','!result||result.expired||result.denied'));
   for(let [k,v] of files){
     if(k==="mini/checkout_p5_cashier.js")v='exports.cashier=({order})=>async()=>{await order("start");return order("check")};';
     if(k==="mini/desk.js")v=v.slice(0,v.indexOf("if(!initialized)"))+'throw Error("本次不开放代选");};';
     if(k==="mini/pages/workbench.wxml")v=v.replace('<button bindtap="pick">代客选货</button>',"");
     if(k==="mini/app.json"){const a=JSON.parse(v);a.pages.unshift("pages/ops");a.window.navigationBarTitleText="营业保障 · 不扣款";v=JSON.stringify(a)}
     if(k.endsWith(".js")||k.endsWith(".wxml")){
       v=String(v).replaceAll("checkoutP5CartOrder",name).replaceAll("p4:cloud-demo","ops01:mock")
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

   step="acl";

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
}catch(e){console.error("stopped:",step,e.name,e.stack.match(/ops_live.mjs:\d+/)?.[0]);process.exitCode=1;}
