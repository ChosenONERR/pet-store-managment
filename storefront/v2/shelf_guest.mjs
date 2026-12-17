import {readFile,writeFile,mkdir,readdir} from "node:fs/promises";
import {dirname,join} from "node:path";
import {fileURLToPath,pathToFileURL} from "node:url";
import {randomUUID} from "node:crypto";
import {settings,tcb,storageRoot,deployRegistration,deployGuestShop} from "./shelf_private.mjs";
import {sha,digest} from "./cloud_catalog.mjs";
import {currentBatch,customerPhone,functionsFor} from "./shelf_customer.mjs";
import {downloadTarget} from "./shelf_wish_receive.mjs";
import guest from "./shelf_guest.cjs";

const root=fileURLToPath(new URL("../../outputs/xingban_shelf_candidate/",import.meta.url));
const source=name=>readFile(new URL(name,import.meta.url),"utf8");
const json=JSON.stringify;
const check=ok=>{if(!ok)throw Error("unverified")};
async function make(path,data){
  await mkdir(dirname(path),{recursive:true});
  await writeFile(path,data,{flag:"wx",mode:0o600,flush:true});
  check((await readFile(path)).equals(Buffer.from(data)));
}

export function registrationPhone({appid,env,batch}){
  const page=`Page({
    data:{busy:false,done:false,message:""},
    async register(){
      if(this.data.busy||this.data.done)return;
      this.setData({busy:true,message:""});
      try{
        const {result}=await wx.cloud.callFunction({name:"shelfGuest",data:{action:"register",batch:${json(batch)}}});
        if(result.owner)return this.setData({message:"这是店主微信，请换另一个微信扫码。"});
        if(result.denied)return this.setData({message:"当前微信无法登记或入口已过期，请联系店主。"});
        if(result.registered!==true||!/^[a-f0-9]{10}$/.test(result.label))throw Error();
        this.setData({done:true,message:result.label.toUpperCase()});
      }catch{this.setData({message:"暂未确认登记，请检查网络后再试。"});}
      finally{this.setData({busy:false});}
    }
  });`;
  return new Map([
    ["project.config.json",json({appid,projectname:"星伴宠物生活馆",compileType:"miniprogram",
      miniprogramRoot:"mini/",setting:{es6:true,urlCheck:true}})],
    ["mini/app.json",json({pages:["index"],window:{navigationBarTitleText:"宠速星宠物用品店",navigationBarBackgroundColor:"#ffcd28"}})],
    ["mini/app.js","App({onLaunch(){wx.cloud.init({env:"+json(env)+",traceUser:false});}});"],
    ["mini/index.js",page],
    ["mini/index.wxml",`<view class="card">
      <view class="title">{{done?'已登记，等待店主确认':'受邀微信登记'}}</view>
      <block wx:if="{{!done}}">
        <view>仅限店主邀请的第二个微信。点击后会保存此微信在本小程序中的身份摘要和登记时间，仅用于本次验收。</view>
        <button loading="{{busy}}" disabled="{{busy}}" bindtap="register">{{busy?'正在登记':'同意并登记此微信'}}</button>
        <view>{{message}}</view>
      </block>
      <block wx:else><view class="label">{{message}}</view><view>请把上方登记编号告诉店主。确认后，再扫验收码进入店铺。</view></block>
    </view>`],
    ["mini/index.wxss",`page{background:#fff9ee;color:#302112}.card{margin:64rpx 32rpx;padding:42rpx;background:white;border-radius:32rpx;font-size:30rpx;line-height:1.7}
    .title{font-size:40rpx;font-weight:bold;margin-bottom:24rpx}.label{font-size:52rpx;text-align:center;margin:32rpx 0;letter-spacing:4rpx}
    .card button{margin:40rpx 0 24rpx;background:#ffcd28;color:#302112;width:100%;border-radius:60rpx;font-size:32rpx}`]
  ]);
}

const fingerprint=code=>sha(code.replaceAll("\r\n","\n").trim());
let stage="settings";
export function verifyApplicant(policy,file,row,now=Date.now()){
  check(/^[a-f0-9]{64}$/.test(row.user) && row.user!==policy.owner &&
    Object.keys(row).sort().join(",")==="at,user" && Number.isSafeInteger(row.at) &&
    row.at>=policy.start && row.at<=now && now<policy.start+7200000 &&
    file==="shelfGuests/v1/"+policy.batch+"/"+guest.label(policy.batch,row.user)+".json");
  return row.user;
}

async function inspect(){
  const cfg=await settings();
  const dirs=(await readdir(root)).filter(d=>/^guest-[a-f0-9]{32}$/.test(d));
  check(dirs.length===1);
  const dir=join(root,dirs[0]);
  const fn=join(dir,"server/functions/shelfGuest");
  const policy=JSON.parse(await readFile(join(fn,"guest.json"),"utf8"));
  const expected=await readFile(join(dir,"registered.verified"),"utf8");
  check(policy.owner===cfg.member && policy.env===cfg.env && policy.appid===cfg.appid &&
    "guest-"+policy.batch===dirs[0] && Number.isSafeInteger(policy.start) &&
    Date.now()<policy.start+7200000 && policy.bucket+"/shelfPrivate"===await storageRoot(cfg));
  stage="verify";
  const detail=await tcb(cfg,"fn detail shelfGuest");
  check(detail.Status==="Active" && detail.Type==="Event" && detail.Handler==="index.main" &&
    detail.Triggers?.length===0 && fingerprint(detail.CodeInfo)===expected &&
    fingerprint("// Registration "+sha(json(policy)+await source("shelf_caller.cjs"))+"\n"+await source("shelf_guest.cjs"))===expected);
  stage="registration";
  const folder="shelfGuests/v1/"+policy.batch+"/";
  const rows=(await tcb(cfg,"storage list "+folder)).filter(f=>f.key!==folder);
  if(!rows.length){console.log("尚未登记");return;}
  check(rows.length===1);
  const [{key,size}]=rows;
  check(key.startsWith(folder) && /^[a-f0-9]{10}\.json$/.test(key.slice(folder.length)) && size>0 && size<=256);
  const {url}=await tcb(cfg,"storage url "+key);
  const res=await fetch(downloadTarget(url,key),{redirect:"error",signal:AbortSignal.timeout(15000)});
  check(res.ok);
  const data=Buffer.from(await res.arrayBuffer());
  check(data.length===Number(size));
  const user=verifyApplicant(policy,key,JSON.parse(data));
  console.log("唯一非店主登记核验通过，未放行");
  return {policy,user,dir};
}
export function confirmedUser(policy,row,code){
  check(typeof code==="string" && /^[A-F0-9]{10}$/.test(code) &&
    guest.label(policy.batch,row).toUpperCase()===code && row!==policy.owner);
  return row;
}

export async function guestPack(cfg,info,raw,member,start){
  check(digest(member) && member!==cfg.member && Number.isSafeInteger(start));
  const phone=await customerPhone(cfg);
  const src=phone.get("mini/source.js");
  check(src.includes('name: "shelfCustomer"') && src.includes('name:"shelfWish"'));
  phone.set("mini/source.js",src.replace('name: "shelfCustomer"','name: "shelfGuest"')
    .replace('name:"shelfWish"','name:"shelfGuest"')
    .replace("petstar:shelfCustomer:", "petstar:shelfGuest:"+start+":"));
  const files=await functionsFor(cfg,info,raw,{mode:"members",members:[member]});
  const server=new Map();
  for(const [name,data] of files){
    const [,folder,leaf]=name.split("/");
    if(leaf==="customer.json")continue;
    if(leaf==="index.js")server.set(folder==="shelfWish"?"shelf_wish_queue.cjs":"shelf_customer.cjs",data);
    else if(!server.has(leaf))server.set(leaf,data);
  }
  const settingsFor=name=>JSON.parse(files.get("functions/"+name+"/customer.json"));
  const policy={...settingsFor("shelfCustomer"),...settingsFor("shelfWish"),start};
  server.set("customer.json",json(policy));
  server.set("package.json",json({name:"shelfguest",private:true,main:"index.js",dependencies:{"wx-server-sdk":"3.0.1"}}));
  const revision=sha(json([...server].map(([name,data])=>[name,sha(data)])));
  server.set("index.js","// Guest preview "+revision+"\n"+await source("shelf_guest_shop.cjs"));
  return {phone,server};
}

async function approve(){
  const code=(await new Promise((resolve,reject)=>{
    let input="";
    process.stdin.setEncoding("utf8").on("data",chunk=>input+=chunk).on("end",()=>resolve(input.trim())).on("error",reject);
  }));
  const {policy,user,dir}=await inspect();
  stage="match";
  const member=confirmedUser(policy,user,code);
  console.log("登记编号一致");
  const cfg=await settings();
  const {info,raw}=await currentBatch(cfg);
  const live=JSON.parse(await readFile(join(root,"active.json"),"utf8"));
  check(info.root===policy.bucket+"/shelfPrivate" && info.revision===live.revision && info.at===live.at);
  stage="pack";
  const start=Date.now();
  const {phone,server}=await guestPack(cfg,info,raw,member,start);
  for(const file of ["owner.js","owner.png"]){
    const asset=await readFile(join(root,live.phone,"phone/mini",file));
    check(asset.length>25 && asset.equals(await readFile(join("D:/pet_store/website/outputs/xingban_demo_contact_20261215",file))));
    phone.set("mini/"+file,asset);
  }
  const out=join(dir,"acceptance");
  const project=join(out,"server");
  const fn=join(project,"functions/shelfGuest");
  await mkdir(out);
  for(const [name,data] of phone){
    check(!Buffer.from(data).includes(member) && !Buffer.from(data).includes(cfg.member));
    await make(join(out,"phone",name),data);
  }
  await make(join(project,"project.config.json"),json({appid:cfg.appid,compileType:"miniprogram",cloudfunctionRoot:"functions/"}));
  for(const [name,data] of server)await make(join(fn,name),data);
  check((await readdir(fn)).length===server.size);
  stage="deploy";
  check(Date.now()<policy.start+7200000);
  await deployGuestShop(cfg,project,policy.batch,member);
  stage="readback";
  const expected=fingerprint(server.get("index.js"));
  for(let attempt=0;attempt<5;attempt++){
    const detail=await tcb(cfg,"fn detail shelfGuest");
    check(detail.Type==="Event" && detail.Handler==="index.main" && detail.Triggers?.length===0);
    if(detail.Status==="Active" && fingerprint(detail.CodeInfo)===expected)break;
    check(attempt<4);
    await new Promise(resolve=>setTimeout(resolve,2500));
  }
  const result=await tcb(cfg,"fn invoke shelfGuest");
  const reply=typeof result.RetMsg==="string"?JSON.parse(result.RetMsg):result.RetMsg;
  check(result.InvokeResult===0 && !result.ErrMsg && reply?.denied===true);
  await make(join(out,"shop.verified"),expected);
  console.log("限时验收已核对",info.cards,new Date(start+7200000).toLocaleString("zh-CN"));
}
async function register(){
  const cfg=await settings();
  const {info}=await currentBatch(cfg);
  stage="preflight";
  const list=await tcb(cfg,"fn list");
  check(list.TotalCount===list.Functions.length && !list.Functions.some(f=>f.FunctionName==="shelfGuest"));
  check(await storageRoot(cfg)===info.root);
  stage="build";
  const batch=randomUUID().replaceAll("-","");
  const dir=join(root,"guest-"+batch);
  const server=join(dir,"server");
  const fn=join(server,"functions/shelfGuest");
  const {appid,env,member:owner}=cfg;
  const start=Date.now();
  const policy={appid,env,batch,owner,start,bucket:info.root.slice(0,-"/shelfPrivate".length)};
  const files=registrationPhone(policy);
  for(const [name,data] of files){
    if(name.endsWith(".js"))new Function(data);
    check(!data.includes(owner));
    await make(join(dir,"phone",name),data);
  }
  await make(join(server,"project.config.json"),json({appid,compileType:"miniprogram",cloudfunctionRoot:"functions/"}));
  await make(join(fn,"guest.json"),json(policy));
  await make(join(fn,"package.json"),json({name:"shelfguest",private:true,main:"index.js",dependencies:{"wx-server-sdk":"3.0.1"}}));
  const caller=await source("shelf_caller.cjs");
  await make(join(fn,"shelf_caller.cjs"),caller);
  const code="// Registration "+sha(json(policy)+caller)+"\n"+await source("shelf_guest.cjs");
  await make(join(fn,"index.js"),code);
  check((await readdir(fn)).length===4);
  stage="deploy";
  await deployRegistration(cfg,server);
  stage="verify";
  let detail=await tcb(cfg,"fn detail shelfGuest");
  const safe=f=>f.Status==="Active" && f.Type==="Event" && f.Handler==="index.main" && f.Triggers?.length===0;
  if(safe(detail) && fingerprint(detail.CodeInfo)==="8ffe4af1afe0de2c4f7088cb444fdfd80363ea22f31a5a5f1dd5e9cb47e20cca"){
    await deployRegistration(cfg,server);
    detail=await tcb(cfg,"fn detail shelfGuest");
  }
  check(safe(detail) && fingerprint(detail.CodeInfo)===fingerprint(code));
  const result=await tcb(cfg,"fn invoke shelfGuest");
  const reply=typeof result.RetMsg==="string"?JSON.parse(result.RetMsg):result.RetMsg;
  check(result.InvokeResult===0 && !result.ErrMsg && reply?.denied===true);
  await make(join(dir,"registered.verified"),fingerprint(code));
  console.log("登记入口已核验，到期时间",new Date(start+7200000).toLocaleString("zh-CN"));
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  check(process.argv.length===3 && ["--register","--inspect","--approve"].includes(process.argv[2]));
  (process.argv[2]==="--inspect"?inspect():process.argv[2]==="--approve"?approve():register()).catch(()=>{
    console.error("登记入口未核准，请检查阶段，不要重放：",stage);process.exitCode=1;
  });
}
