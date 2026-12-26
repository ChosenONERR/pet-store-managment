// Developer simulator only; separate read-only project, no upload or payment interface.
import {readFile,mkdir,writeFile} from "node:fs/promises";
import {resolve,join,delimiter} from "node:path";
import {createRequire} from "node:module";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import assert from "node:assert/strict";
import {setTimeout as sleep} from "node:timers/promises";
const folder=resolve("outputs/checkout_store_retail01/shipping03");
const projectPath=join(folder,"diagnostic02");
let stage="prepare",mini;
try{
  const {appid,env}=JSON.parse(await readFile(join(folder,"checkoutStoreShipping/binding.json"),"utf8"));
  const files={
    "project.config.json":JSON.stringify({appid,compileType:"miniprogram",miniprogramRoot:"./",setting:{es6:true},libVersion:"3.9.0",projectname:"shipping-diagnostic"}),
    "app.js":"App({onLaunch(){wx.cloud.init({env:"+JSON.stringify(env)+",traceUser:false})}})",
    "app.json":JSON.stringify({pages:["status"]}),
    "status.wxml":"<view>微信发货权限（只读） {{message}}</view>",
    "status.js":`Page({data:{message:"查询中"},async onLoad(){
      try{
        const {result:r}=await wx.cloud.callFunction({name:"checkoutStoreShipping",data:{check:"shipping_status"}});
        this.setData({message:r.denied?"请使用店主登录":r.managed===true?"已开通":r.managed===false?"未开通":"未确认",code:r.code??null,
          managed:typeof r.managed==="boolean"?r.managed:null,denied:r.denied===true,done:true});
      }catch(e){this.setData({done:true,message:"调用失败",code:Number(e.errCode)||null})}
    }})`
  };
  if(process.argv[2]==="prepare"){
    await mkdir(projectPath);
    for(const [k,v] of Object.entries(files))await writeFile(join(projectPath,k),v,{flag:"wx",mode:0o600});
  }
  for(const [k,v] of Object.entries(files))assert.equal(await readFile(join(projectPath,k),"utf8"),v);
  const bin=process.env.PATH.split(delimiter).find(d=>d.includes("_npx"));
  assert(bin.toLowerCase().startsWith(resolve(process.env.LOCALAPPDATA,"npm-cache","_npx").toLowerCase()+"\\"));
  const pkg=join(bin,"..","miniprogram-automator");
  assert.equal(JSON.parse(await readFile(join(pkg,"package.json"),"utf8")).version,"0.13.0");
  stage="simulator";
  assert(/^[a-zA-Z]:[a-zA-Z0-9_/\\.\-]+$/.test(projectPath));
  await promisify(execFile)("cmd.exe",["/d","/c","D:\\Tencent\\微信web开发者工具\\cli.bat auto --project "+projectPath+" --auto-port 29632"],{windowsHide:true,timeout:30000});
  await sleep(11000);
  mini=await createRequire(import.meta.url)(pkg).connect({wsEndpoint:"ws://127.0.0.1:29632"});
  stage="read";
  for(let i=0;i<30;i++){
    await sleep(800);
    const page=await mini.currentPage();
    if(page?.path!=="status")continue;
    const r=await page.data();
    if(!r.done)continue;
    console.log({denied:r.denied===true,code:Number.isInteger(r.code)?r.code:null,
      managed:typeof r.managed==="boolean"?r.managed:null});
    stage="complete";break;
  }
  assert(stage==="complete");
}catch(e){
  const hints=String(e.message).replace(/[^\u4e00-\u9fff\s]/g,"").match(/[\u4e00-\u9fff]+/g);
  console.log("check stopped",stage,e.name,e.code,hints?.join(","),e.stack?.match(/\w+\.js:\d+/)?.[0]);process.exitCode=1;
}
finally{if(mini)await mini.close().catch(()=>{});else process.exit(1);}
