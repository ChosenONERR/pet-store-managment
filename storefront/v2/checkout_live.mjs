import {settings,storageRoot,tcb} from "./shelf_private.mjs";
import {trialPhone} from "./checkout_trial.mjs";
import {startDesk} from "./checkout_desk.mjs";
import {mkdir,writeFile,readFile} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import {resolve,dirname} from "node:path";
import {randomBytes,createHash} from "node:crypto";
import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";
const [mode,path]=process.argv.slice(2);
assert(/^outputs\/checkout_p1_live\d+$/.test(path));
const dir=resolve(path),server=dir+"/server",fn=server+"/functions/checkoutTrial";
const save=async(file,data)=>{
  await mkdir(dirname(file),{recursive:true});
  await writeFile(file,data,{flag:"wx"});
};
const wx=args=>execFileSync("cmd.exe",["/d","/c","D:\\Tencent\\微信web开发者工具\\cli.bat "+args],{windowsHide:true,stdio:"pipe",timeout:150000});
let stage="settings";
async function run(){
  const cfg=await settings();
  const {appid,env,member:owner}=cfg;
  assert(/^[a-f0-9]{64}$/.test(owner)&&/^[a-z0-9-]+$/.test(env)&&!/[\s&%|]/.test(dir));
  if(mode==="deploy"){
    stage="private";
    const bucket=(await storageRoot(cfg)).replace(/\/shelfPrivate$/,"");
    const l=await tcb(cfg,"fn list");
    assert(l.TotalCount===l.Functions.length&&!l.Functions.some(f=>f.FunctionName==="checkoutTrial"));
    stage="build";
    const files=await trialPhone(cfg);
    await mkdir(dir);
    for(const [key,data] of files)await save(dir+"/phone/"+key,data);
    await save(server+"/project.config.json",JSON.stringify({appid,compileType:"miniprogram",cloudfunctionRoot:"functions/"}));
    await save(fn+"/package.json",JSON.stringify({name:"checkouttrial",private:true,main:"index.js",dependencies:{"wx-server-sdk":"3.0.1"}}));
    for(const file of ["checkout_live.cjs","checkout_owner.mjs","shelf_caller.cjs"])
      await save(fn+"/"+(file==="checkout_live.cjs"?"index.js":file),await readFile(new URL(file,import.meta.url)));
    const policy={appid,env,owner,bucket,start:Date.now(),folder:"checkoutTrial/"+randomBytes(16).toString("hex")+"/"};
    await save(fn+"/policy.json",JSON.stringify(policy));
    stage="deploy";
    wx("cloud functions deploy --env "+env+" --project "+server+" --paths "+fn+" --remote-npm-install");
  }
  const p=JSON.parse(await readFile(fn+"/policy.json"));
  assert(p.owner===owner&&p.env===env&&p.appid===appid&&Date.now()<p.start+7200000&&/^checkoutTrial\/[a-f0-9]{32}\/$/.test(p.folder));
  if(mode==="desk")return desk(cfg,p);
  if(/^repair\d+$/.test(mode)){
    const old=await tcb(cfg,"fn detail checkoutTrial");
    const prev=mode==="repair2"?"repair":"repair"+(Number(mode.slice(6))-1);
    assert(old.CodeInfo.trim()===(await readFile(dir+"/"+prev+"/functions/checkoutTrial/index.js","utf8")).trim());
    assert(await storageRoot(cfg)===p.bucket+"/shelfPrivate");
    const next=dir+"/"+mode,target=next+"/functions/checkoutTrial";
    await save(next+"/project.config.json",await readFile(server+"/project.config.json"));
    for(const file of ["policy.json","package.json","checkout_owner.mjs","shelf_caller.cjs"])
      await save(target+"/"+file,await readFile(fn+"/"+file));
    await save(target+"/index.js",await readFile(new URL("checkout_live.cjs",import.meta.url)));
    wx("cloud functions deploy --env "+env+" --project "+next+" --paths "+target+" --remote-npm-install");
  }
  stage="verify";
  let f=await tcb(cfg,"fn detail checkoutTrial");
  if(mode==="template"&&f.Status==="Active"&&f.Type==="Event"&&f.Triggers?.length===0&&
    createHash("sha256").update(f.CodeInfo.replaceAll("\r\n","\n").trim()).digest("hex")==="8ffe4af1afe0de2c4f7088cb444fdfd80363ea22f31a5a5f1dd5e9cb47e20cca"){
    assert(await storageRoot(cfg)===p.bucket+"/shelfPrivate");
    console.log("template verified");
    wx("cloud functions deploy --env "+env+" --project "+server+" --paths "+fn+" --remote-npm-install");
    f=await tcb(cfg,"fn detail checkoutTrial");
  }
  assert(f.Status==="Active"&&f.Type==="Event"&&f.Handler==="index.main"&&f.Triggers?.length===0);
  assert(f.CodeInfo.replaceAll("\r","").trim()===(await readFile(new URL("checkout_live.cjs",import.meta.url),"utf8")).replaceAll("\r","").trim());
  stage="deny";
  const r=await tcb(cfg,"fn invoke checkoutTrial");
  const reply=typeof r.RetMsg==="string"?JSON.parse(r.RetMsg):r.RetMsg;
  if(reply?.unavailable)console.log(reply.step,reply.missing,reply.kind,reply.issue,reply.dep);
  assert(r.InvokeResult===0&&!r.ErrMsg&&(typeof r.RetMsg==="string"?JSON.parse(r.RetMsg):r.RetMsg)?.denied);
  stage="preview";
  wx("preview --project "+dir+"/phone --qr-format image --qr-output "+dir+"/preview.png");
  assert((await readFile(dir+"/preview.png")).length>500);
  console.log("verified",new Date(p.start+7200000).toLocaleString("zh-CN"));
}
run().catch(e=>{console.log(stage,e.name,e.status);process.exitCode=1;});

async function desk(cfg,p){
  assert(await storageRoot(cfg)===p.bucket+"/shelfPrivate");
  const {server}=startDesk(Date.now,{async exchange(item,signal){
    if(item.until>=p.start+7200000)throw Error();
    const local=dir+"/"+item.requestId;
    await save(local+"/current.json",JSON.stringify(item));
    await tcb(cfg,"storage upload "+local+" "+p.folder+" --times 2");
    while(!signal.aborted&&Date.now()<item.until){
      const list=await tcb(cfg,"storage list "+p.folder);
      const has=choice=>list.some(f=>f.key===p.folder+item.requestId+"-"+choice);
      if(has("reject"))return {...item,choice:"reject"};
      if(has("approve"))return {...item,choice:"approve"};
      await delay(1800);
    }
    return null;
  }});
  server.once("listening",()=>console.log("http://127.0.0.1:"+server.address().port+"/"));
  setTimeout(()=>server.close(),p.start+7200000-Date.now());
}
