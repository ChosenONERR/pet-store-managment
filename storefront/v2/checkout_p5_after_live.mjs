import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {readFileSync,mkdirSync,writeFileSync} from "node:fs";
import {resolve,dirname,join} from "node:path";
import {settings} from "./shelf_private.mjs";
import {cartBundle} from "./checkout_p5_cart_bundle.mjs";
import {orderDemo} from "./checkout_p4_phone.mjs";
import {installCartCheckout} from "./checkout_p5_cart_phone.mjs";
const root=resolve("outputs/checkout_p5_after01"),server=root+"/server",name="checkoutP5AfterTrial";
const table="checkout_p5_cart_after01",dir=server+"/"+name;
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
 assert.equal(mode,"verify"); // Provisioned once. Do not restart.
 if(mode==="deploy"){
   assert(!exists());
   assert.deepEqual(db({listCollections:1,filter:{name:table},nameOnly:true}),[]);
   step="package";
   const bundle=await cartBundle(),files=await installCartCheckout(await orderDemo(),{env});
   mkdirSync(root);
   for(const [key,v] of bundle)if(key.startsWith("private/")&&!/index\.mjs$|backend|notice|relay/.test(key.replace("shop_index.mjs","shop"))){
     if(key.endsWith("checkout_p5_wechat.mjs"))continue;
     save(dir+"/"+key.slice(8),key.endsWith("cart_pay.mjs")?`
export function cartPayChannel(policy,{paidId}){
  if(policy.collection!=="checkout_p5_cart_after01"||policy.mchid!=="0000000000")throw Error();
  return {enabled:()=>false,refund:async()=>null,refundQuery:async ref=>({
    transaction_id:"TEST"+paidId,out_trade_no:paidId,out_refund_no:ref,refund_id:"TEST"+ref,
    channel:"ORIGINAL",status:"SUCCESS",amount:{currency:"CNY",total:8800,payer_total:8800,refund:8800,payer_refund:8800}
  })};
}`:v);
   }
   save(dir+"/index.js",readFileSync(new URL("checkout_p5_after_trial.cjs",import.meta.url)));
   save(dir+"/package.json",JSON.stringify({name:"centertrial",private:true,main:"index.js",dependencies:{"wx-server-sdk":"3.0.1"},overrides:{sax:"1.8.1"}}));
   save(server+"/cloudbaserc.json",JSON.stringify({envId:env,functionRoot:".",functions:[{name,timeout:15,runtime:"Nodejs20.19",handler:"index.main"}]}));
   const phone=root+"/phone/";
   save(phone+"project.config.json",JSON.stringify({appid,compileType:"miniprogram",miniprogramRoot:"mini/",libVersion:"3.15.2",projectname:"P5After01",setting:{es6:true}}));
   save(phone+"mini/app.js","App({});");
   save(phone+"mini/app.json",JSON.stringify({pages:["pages/orders"],window:{navigationBarBackgroundColor:"#ffcd28"}}));
   for(const ext of ["js","json","wxss","wxml"]){
     const k="mini/pages/orders."+ext;
     save(phone+k,files.get(k)
        .replace("couponResult,","couponResult,trial:order.trialDue?'返券后再次核价：¥98.00 → ¥'+(order.trialDue/100).toFixed(2):'',")
        .replace('<view class="hint">到店自提','<view class="hint">到店自提')
        .replace('<view bindtap="toggle"','<view wx:if="{{item.trial}}" class="notice">{{item.trial}}</view><view bindtap="toggle"')
        .replaceAll("整单退款","模拟整单退款").replaceAll("原路退回","模拟退回").replaceAll("确认退款","模拟退款")
        .replaceAll("已全额退款","模拟已退款").replaceAll("原路退款已确认","模拟退款已确认")
        .replace("到店自提 · 北京时间","售后模拟 · 不扣款、不实际退款").replace("确认已交货","模拟确认交货").replace("确认已交货？","模拟确认交货？").replace("请核对顾客订单和商品，交货后再确认。","仅测试，不实际交货。"));
   }
   const view=files.get("mini/order_view.js");
   save(phone+"mini/order_view.js",view.slice(view.indexOf("const price="),view.indexOf("const remaining="))+"module.exports={receipt};");
   save(phone+"mini/cart_service.js",files.get("mini/cart_service.js").replace("checkoutP5CartOrder",name).replace('["preview","submit","resolve",','['));
   step="package check";
   await import((await import("node:url")).pathToFileURL(dir+"/checkout_p5_cart_order.mjs"));
   for(const f of ["pages/orders","cart_service","order_view"])new Function(readFileSync(phone+"mini/"+f+".js","utf8"));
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
