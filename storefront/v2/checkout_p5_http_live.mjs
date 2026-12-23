// Single authorized build. Never redeploy over an existing function or renew a batch.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdir,readFile,writeFile,readdir} from "node:fs/promises";
import {resolve,dirname} from "node:path";
import {settings,tcb} from "./shelf_private.mjs";
import trial from "./checkout_p5_http.cjs";

const name="checkoutP5AccessTrial",mode=process.argv[2];
const control="checkoutP5AccessControl",paired=mode==="control-deploy"||mode==="control-preview";
const dir=resolve("outputs/checkout_p5_http01"),fn=dir+"/function";
const save=async(file,data)=>{
  await mkdir(dirname(file),{recursive:true});
  await writeFile(file,data,{flag:"wx",mode:file.endsWith("scf_bootstrap")?0o755:0o600});
};
const beijing=start=>new Date(start+7200000+28800000).toISOString().slice(0,19).replace("T"," ");
let stage="preflight";
async function run(){
  assert(paired||["deploy","fix-post","verify","preview","preview-diagnostic"].includes(mode));
  const cfg=await settings();
  assert(/^xingban-pet-[a-z0-9]{17}$/.test(cfg.env)&&/^wx[0-9a-f]{16}$/.test(cfg.appid));
  assert(/^[A-Za-z0-9_:./\\-]+$/.test(dir));
  const read=async()=>{const r=await tcb(cfg,'api tcb DescribeSecurityRule --body "{\\"EnvId\\":\\"'+cfg.env+
    '\\",\\"ResourceType\\":\\"FUNCTION\\"}"');const acl=r.Response??r;
    assert.equal(acl.AclTag,"CUSTOM");return JSON.parse(acl.Rule);};
  const routes=async()=>assert.deepEqual(await tcb(cfg,"gateway route list"),[]);
  if(mode==="deploy"){
    await routes();
    assert(!Object.hasOwn(await read(),name));
    const list=await tcb(cfg,"fn list");
    assert(list.TotalCount===list.Functions.length&&!list.Functions.some(f=>f.FunctionName===name));
    await mkdir(dir);
    await save(dir+"/start.json",JSON.stringify({start:Date.now()}));
  }
  const {start}=JSON.parse(await readFile(dir+"/start.json","utf8"));
  const active=()=>assert(Number.isSafeInteger(start)&&Date.now()>=start&&Date.now()<start+7200000);
  active();
  console.log("Beijing expiry",beijing(start));
  const files={
    "index.js":'const http=require("node:http");\n'+trial.respond.toString()+
      '\nhttp.createServer((req,res)=>respond(req,res,'+start+')).listen(9000,"0.0.0.0");\n',
    scf_bootstrap:"#!/bin/bash\nexec /var/lang/node20/bin/node index.js\n"
  };
  if(mode==="deploy"){
    for(const [key,data] of Object.entries(files))await save(fn+"/"+key,data);
    assert.deepEqual((await readdir(fn)).sort(),Object.keys(files));
    for(const [key,data] of Object.entries(files))assert.equal(await readFile(fn+"/"+key,"utf8"),data);
    stage="create HTTP function";
    await tcb(cfg,"fn deploy "+name+" --dir "+fn+" --httpFn --runtime Nodejs20.19 --install-dependency false");
    return console.log("deployment returned");
  }
  stage="function and rule";
  const [f,rules]=await Promise.all([tcb(cfg,"fn detail "+name),read(),routes()]);
  assert(f.Type==="HTTP"&&f.Status==="Active"&&f.Triggers?.length===0);
  assert.deepEqual(rules[name],{invoke:false});
  if(paired){
    stage="control preflight";
    assert.equal(start,Date.parse("2026-12-21T09:59:36.096+08:00"));
    assert.equal(f.Runtime,"Nodejs20.19");
    assert.deepEqual(Object.keys(rules).filter(k=>k.includes("*")),["*"]);
    assert.equal(rules["*"].invoke.replace(/\s+/g,""),"auth!=null&&auth.loginType!='ANONYMOUS'");
    assert(!Object.hasOwn(rules,control));
    const target=dir+"/function_post";
    const entries=await readdir(target,{withFileTypes:true});
    assert(entries.every(e=>e.isFile()));
    assert.deepEqual(entries.map(e=>e.name).sort(),Object.keys(files).sort());
    for(const [key,data] of Object.entries(files))assert.equal(await readFile(target+"/"+key,"utf8"),data);
    if(mode==="control-deploy"){
      const list=await tcb(cfg,"fn list");
      assert(list.TotalCount===list.Functions.length&&!list.Functions.some(item=>item.FunctionName===control));
      active();
      stage="create separate control";
      await tcb(cfg,"fn deploy "+control+" --dir "+target+" --httpFn --runtime Nodejs20.19 --install-dependency false");
      stage="control rule readback";
      assert.deepEqual(await read(),rules);
      await routes();
      return console.log("control deployment returned, rules unchanged, no gateway routes");
    }
    const other=await tcb(cfg,"fn detail "+control);
    assert(other.Type==="HTTP"&&other.Status==="Active"&&other.Runtime===f.Runtime&&other.Triggers?.length===0);
  }
  stage="management call";
  active();
  const result=await tcb(cfg,"fn invoke "+name+" -X POST -d {}");
  if(mode==="fix-post"){
    assert.equal(result.status,404);
    assert.deepEqual(typeof result.body==="string"?JSON.parse(result.body):result.body,{status:404});
    const target=dir+"/function_post";
    assert.deepEqual((await readdir(target)).sort(),Object.keys(files));
    for(const [key,data] of Object.entries(files))assert.equal(await readFile(target+"/"+key,"utf8"),data);
    assert((await readFile(fn+"/index.js","utf8")).includes("respond(req,res,"+start+")"));
    stage="same-window code only";
    active();
    assert.equal(f.Runtime,"Nodejs20.19");
    await tcb(cfg,"fn deploy "+name+" --dir "+target+" --httpFn --runtime Nodejs20.19 --install-dependency false --force");
    return console.log("post handler updated");
  }
  assert(Number(result.status)===200&&trial.verdict({data:result.body},start)==="direct");
  if(paired){
    active();
    const second=await tcb(cfg,"fn invoke "+control+" -X POST -d {}");
    assert(Number(second.status)===200&&trial.verdict({data:second.body},start)==="direct");
    console.log("both management calls matched current trial");
  }
  active();
  console.log("HTTP control verified; no routes or triggers; deny rule verified");
  if(mode==="verify")return;
  stage="phone";
  const config={name,env:cfg.env,start,until:beijing(start)};
  if(paired)config.control=control;
  const suffix=paired?"_control":mode==="preview-diagnostic"?"_diagnostic":"";
  const phone=dir+"/phone"+suffix;
  await mkdir(phone);
  const parts={
    "project.config.json":JSON.stringify({appid:cfg.appid,compileType:"miniprogram",libVersion:"3.15.2",
      miniprogramRoot:"mini/",projectname:"P5AccessCheck",setting:{es6:true}}),
    "mini/app.js":'App({onLaunch(){if(wx.cloud)wx.cloud.init({env:"'+cfg.env+'",traceUser:false});}});',
    "mini/app.json":JSON.stringify({pages:["pages/check"],window:{navigationBarTitleText:"宠速星 · 权限验收",navigationBarBackgroundColor:"#ffcd28"}}),
    "mini/pages/check.js":"Page(("+(paired?trial.compare:trial.phone).toString()+")("+JSON.stringify(config)+","+trial.verdict.toString()+"));",
    "mini/pages/check.wxml":'<view class="card"><view class="label">P5 · 微信权限'+(paired?"对照 03":"复核 02")+'</view>'+
      '<view class="title {{kind}}">{{heading}}</view><view>{{tip}}</view>'+
      '<view class="detail" wx:if="{{checkedAt}}"><view>检查时间：{{checkedAt}}（北京）</view>'+
      (paired?'<view class="row"><text>对照入口</text><text>{{open}}</text></view>'+
        '<view class="row"><text>受限入口</text><text>{{locked}}</text></view>':'<view wx:if="{{code}}">{{code}}</view>')+'</view>'+
      '<button disabled="{{busy || kind === \'expired\'}}" loading="{{busy}}" bindtap="check">{{busy ? "检查中" : (kind ? "重新检查" : "开始检查")}}</button>'+
      '<view class="note">截止：{{until}}（北京时间）</view></view>',
    "mini/pages/check.wxss":'page{background:#fffaef;color:#342517;font-size:30rpx;line-height:1.6}'+
      '.card{margin:60rpx 30rpx;padding:42rpx 32rpx;background:white;border-radius:32rpx}'+
      '.title{font-weight:bold;font-size:42rpx;margin:22rpx 0;color:#864c15}.direct{color:#b22c19}.denied{color:#087142}'+
      'button{background:#ffcd28;color:#342517;margin:46rpx 0 22rpx;border-radius:50rpx}button:after{border:0}'+
      '.detail{margin-top:26rpx;padding:20rpx;border-radius:16rpx;background:#fff6db;font-size:26rpx;word-break:break-all}'+
      '.row{display:flex;justify-content:space-between;margin-top:16rpx;padding-top:16rpx;border-top:1rpx solid #e8d6a8}'+
      '.row text:first-child{font-weight:600;flex-shrink:0;margin-right:16rpx}.row text:last-child{text-align:right}'+
      '.note,.label{color:#736356;font-size:26rpx}'
  };
  for(const [key,data] of Object.entries(parts))await save(phone+"/"+key,data);
  const file=dir+"/preview"+suffix+".png";
  stage="WeChat preview";
  active();
  execFileSync("cmd.exe",["/d","/c","D:\\Tencent\\微信web开发者工具\\cli.bat preview --project "+phone+
    " --qr-format image --qr-output "+file],{windowsHide:true,stdio:"pipe",timeout:150000});
  const image=await readFile(file);
  assert(image.length>1000);
  if(image.readUInt16BE(0)===0xffd8&&image.readUInt16BE(image.length-2)===0xffd9)
    await save(dir+"/preview"+suffix+".jpg",image);
  else assert(image.subarray(0,8).toString("hex")==="89504e470d0a1a0a");
  active();
  console.log("local preview ready");
}
run().catch(e=>{console.error(stage,e.name,e.code==="ERR_ASSERTION"?"validation failed":"unavailable");process.exitCode=1;});
