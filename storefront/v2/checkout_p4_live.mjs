// One authorized test batch. No production writes, no auto-renewal, no cleanup.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash,randomBytes} from "node:crypto";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {resolve,dirname} from "node:path";
import {settings,tcb,storageRoot} from "./shelf_private.mjs";
import {execute} from "./checkout_coupon_db.mjs";
import {cloudPhone} from "./checkout_p4_cloud_phone.mjs";
import {checkIdentity} from "./checkout_identity.mjs";

const mode=process.argv[2],name="checkoutP4PickTrial",table="checkout_p4_trial02";
const dir=resolve("outputs/checkout_p4_live02"),server=dir+"/server",fn=server+"/functions/"+name;
const source=file=>readFile(new URL(file,import.meta.url));
const text=data=>data.toString().replaceAll("\r","").trim();
async function save(file,data){
  await mkdir(dirname(file),{recursive:true});
  await writeFile(file,data,{flag:"wx"});
}
function wx(args){
  execFileSync("cmd.exe",["/d","/c","D:\\Tencent\\微信web开发者工具\\cli.bat "+args],
    {windowsHide:true,stdio:"pipe",timeout:150000});
}
let stage="preflight";
async function run(){
  assert(["build","deploy","template","verify","preview","seed"].includes(mode));
  const cfg=await settings();
  const {member:owner,env,appid}=cfg;
  assert(/^[a-f0-9]{64}$/.test(owner)&&/^[a-z0-9-]+$/.test(env)&&!/[^A-Za-z0-9_:\\./-]/.test(dir));
  const files=await cloudPhone(cfg);
  const serverFiles=new Map([["index.js",await source("checkout_p4_cloud.cjs")],
    ["sample.js",files.get("mini/sample.js")],
    ["package.json",JSON.stringify({name:"checkoutp4trial",private:true,main:"index.js",dependencies:{"wx-server-sdk":"3.0.1"}})]]);
  for(const file of ["checkout_p4.js","checkout_unit.js","checkout_coupons.mjs","shelf_caller.cjs"])
    serverFiles.set(file,await source(file));
  const old=JSON.parse(await readFile("outputs/checkout_p4_live01/server/functions/checkoutP4Trial/policy.json"));
  assert(old.owner===owner&&old.env===env&&old.appid===appid&&/^[a-f0-9]{32}$/.test(old.batch));
  const prior="checkout_p4_trial01";
  const row=(await execute(cfg,prior,{find:prior,filter:{_id:old.batch},limit:1},"QUERY")).results[0][0];
  const guest=JSON.parse(row.payload).guest;
  assert(/^[a-f0-9]{64}$/.test(guest));
  console.log("previous pair verified");
  if(mode==="build"){
    await mkdir(dir);
    for(const [k,v] of files)await save(dir+"/phone/"+k,v);
    await save(server+"/project.config.json",JSON.stringify({appid,compileType:"miniprogram",cloudfunctionRoot:"functions/"}));
    for(const [k,v] of serverFiles)await save(fn+"/"+k,v);
  }
  await checkIdentity(dir+"/phone");
  for(const [k,v] of serverFiles)assert((await readFile(fn+"/"+k)).equals(Buffer.from(v)));
  for(const [k,v] of files)assert((await readFile(dir+"/phone/"+k)).equals(Buffer.from(v)));
  if(mode==="build")return console.log("phone and function checked locally");
  await storageRoot(cfg);
  if(mode==="deploy"){
    const list=await tcb(cfg,"fn list");
    assert(list.TotalCount===list.Functions.length&&!list.Functions.some(f=>f.FunctionName===name));
    stage="create isolated collection";
    const result=await execute(cfg,table,{create:table});
    const ok=result.results[0][0].ok;
    assert(Number(ok?.$numberDouble??ok)===1);
    console.log("isolated collection created");
    await save(fn+"/policy.json",JSON.stringify({env,appid,owner,identityBatch:old.batch,guest,start:Date.now(),batch:randomBytes(16).toString("hex")}));
  }
  const p=JSON.parse(await readFile(fn+"/policy.json"));
  const active=()=>p.start<=Date.now()&&Date.now()<p.start+7200000;
  assert(p.identityBatch===old.batch&&p.guest===guest&&active()&&p.env===env&&p.owner===owner&&p.appid===appid&&/^[a-f0-9]{32}$/.test(p.batch));
  const readRow=async()=>(await execute(cfg,table,{find:table,filter:{_id:p.batch},limit:1},"QUERY")).results[0];
  if(mode==="deploy"||mode==="seed"){
    stage="seed and verify";
    assert((await readRow()).length===0);
    const terms={start:p.start,useStart:p.start,end:p.start+7200000,useEnd:p.start+7200000,
      show:true,stack:true,per:1,limit:1,paused:false,cap:0,tickets:[]};
    const payload=JSON.stringify({rev:0,guest,applicants:[],requests:[],offers:[
      {...terms,id:1,type:"minus",min:8000,value:1000},
      {...terms,id:2,type:"rate",min:10000,value:90,cap:2000}]});
    await execute(cfg,table,{insert:table,documents:[{_id:p.batch,rev:0,payload}]},"INSERT");
    assert((await readRow())[0]?.payload===payload);
    console.log("empty order batch and two test offers verified");
  }
  const deploy=()=>wx("cloud functions deploy --env "+env+" --project "+server+" --paths "+fn+" --remote-npm-install");
  stage="deploy";
  if(mode==="deploy"||mode==="seed"){
    const list=await tcb(cfg,"fn list");
    assert(list.TotalCount===list.Functions.length&&!list.Functions.some(f=>f.FunctionName===name)&&active());
    deploy();
  }
  stage="verify";
  const detail=()=>tcb(cfg,"fn detail "+name);
  const event=f=>f.Status==="Active"&&f.Type==="Event"&&f.Handler==="index.main"&&f.Triggers?.length===0;
  let f=await detail();
  const template=f=>createHash("sha256").update(text(f.CodeInfo)).digest("hex")==="8ffe4af1afe0de2c4f7088cb444fdfd80363ea22f31a5a5f1dd5e9cb47e20cca";
  if(mode==="template"){
    assert(event(f)&&template(f)&&active());
    deploy();
    f=await detail();
  }
  if(template(f))stage="default template";
  assert(event(f)&&text(f.CodeInfo)===text(serverFiles.get("index.js")));
  stage="anonymous denial";
  const response=await tcb(cfg,"fn invoke "+name);
  assert(response.InvokeResult===0&&!response.ErrMsg&&
    (typeof response.RetMsg==="string"?JSON.parse(response.RetMsg):response.RetMsg)?.denied);
  console.log("event and anonymous denial verified; Beijing expiry",new Date(p.start+36000000).toISOString().slice(0,19));
  if(mode==="verify")return;
  stage="preview";
  const file=dir+(mode==="preview"?"/preview-"+Date.now(): "/preview")+".png";
  assert(active());
  wx("preview --project "+dir+"/phone --qr-format image --qr-output "+file);
  assert((await readFile(file)).length>500);
  console.log("preview ready");
}
run().catch(e=>{console.log(stage,e.name,e.status);process.exitCode=1;});
