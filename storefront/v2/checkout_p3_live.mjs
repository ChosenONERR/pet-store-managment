import {settings,tcb,storageRoot} from "./shelf_private.mjs";
import {phone} from "./checkout_p3_phone.mjs";
import {checkIdentity} from "./checkout_identity.mjs";
import {defaults,validate} from "./checkout_banners.mjs";
import {bannerStore} from "./checkout_banner_store.mjs";
import {startDesk} from "./checkout_desk.mjs";
import {mkdir,writeFile,readFile} from "node:fs/promises";
import {dirname,resolve} from "node:path";
import {randomBytes,createHash} from "node:crypto";
import {execFileSync,spawn} from "node:child_process";
import {setTimeout as delay} from "node:timers/promises";
import assert from "node:assert/strict";
import {trialCoupons} from "./checkout_coupon_db.mjs";
const coupons=process.argv[2]?.startsWith("coupons-");
const mode=process.argv[2]?.replace(/^coupons-/,"");
const dir=resolve(coupons?"outputs/checkout_p3_coupon01":"outputs/checkout_p3_live01"),server=dir+"/server",name=coupons?"checkoutP3CouponTrial":"checkoutP3Trial",fn=server+"/functions/"+name;
const nonce=()=>randomBytes(16).toString("hex");
const save=async(file,data)=>{
  await mkdir(dirname(file),{recursive:true});
  await writeFile(file,data,{flag:"wx"});
};
const asset=k=>readFile(new URL(k,import.meta.url));
const wx=args=>execFileSync("cmd.exe",["/d","/c","D:\\Tencent\\微信web开发者工具\\cli.bat "+args],{windowsHide:true,stdio:"pipe",timeout:150000});
let stage="preflight";
async function publish(cfg,p,items){
  assert(!validate(items));
  assert(coupons||!items.some(r=>r.keyword),"旧验收服务不支持自定义词，请在本机模拟后台试用");
  const batch=nonce(),local=dir+"/publish/"+batch,root=p.folder.slice(0,-6);
  const images=items.filter(r=>r.image);
  for(const row of images)
    await save(local+"/images/"+row.key+".jpg",Buffer.from(row.image.slice(23),"base64"));
  if(images.length){
    const dest=root+"images/"+batch+"/";
    await tcb(cfg,"storage upload "+local+"/images "+dest+" --times 2");
    const list=await tcb(cfg,"storage list "+dest);
    assert(images.every(row=>list.some(f=>f.key===dest+row.key+".jpg")));
  }
  const manifest=JSON.stringify({batch,items:items.map(r=>({
    key:r.key,target:r.target,custom:!!r.image,keyword:r.keyword,
    from:r.start?Date.parse(r.start+":00+08:00"):0,
    until:r.end?Date.parse(r.end+":00+08:00"):null
  }))});
  await save(local+"/home/active.json",manifest);
  assert(Date.now()<p.start+7200000);
  await tcb(cfg,"storage upload "+local+"/home "+root+"home/ --times 2");
  await mkdir(local+"/verify");
  await tcb(cfg,"storage download "+root+"home/ "+local+"/verify --dir");
  assert((await readFile(local+"/verify/active.json","utf8"))===manifest);
}

async function run(){
  assert(["deploy","verify","template","desk","preview","home","images"].includes(mode)||(coupons&&mode==="cards"));
  const cfg=await settings();
  const {appid,env,member:owner}=cfg;
  assert(/^[a-f0-9]{64}$/.test(owner)&&/^[a-z0-9-]+$/.test(env)&&!/[^A-Za-z0-9_:\\./-]/.test(dir));
  const bucket=(await storageRoot(cfg)).replace(/\/shelfPrivate$/,"");
  const deploy=()=>wx("cloud functions deploy --env "+env+" --project "+server+" --paths "+fn+" --remote-npm-install");
  if(mode==="deploy"){
    const list=await tcb(cfg,"fn list");
    assert(list.TotalCount===list.Functions.length&&!list.Functions.some(f=>f.FunctionName===name));
    stage="build";
    const files=await phone(cfg,coupons);
    await mkdir(dir);
    for(const [key,data] of files)await save(dir+"/phone/"+key,data);
    await checkIdentity(dir+"/phone");
    await save(server+"/project.config.json",JSON.stringify({appid,compileType:"miniprogram",cloudfunctionRoot:"functions/"}));
    await save(fn+"/package.json",JSON.stringify({name:"checkoutp3trial",private:true,main:"index.js",dependencies:{"wx-server-sdk":"3.0.1"}}));
    await save(fn+"/index.js",await asset("checkout_p3_live.cjs"));
    await save(fn+"/login.cjs",await asset("checkout_live.cjs"));
    for(const k of ["shelf_caller.cjs","checkout_owner.mjs"])await save(fn+"/"+k,await asset(k));
    const policy={appid,env,owner,bucket,start:Date.now(),folder:name+"/"+nonce()+"/login/"};
    if(coupons){
      policy.coupons=true;
      await save(fn+"/checkout_coupons.mjs",await asset("checkout_coupons.mjs"));
    }
    await save(fn+"/policy.json",JSON.stringify(policy));
    stage="seed";
    await publish(cfg,policy,defaults());
    console.log("isolated manifest verified");
    stage="deploy";
    deploy();
  }
  const p=JSON.parse(await readFile(fn+"/policy.json"));
  assert(p.appid===appid&&p.env===env&&p.owner===owner&&p.bucket===bucket&&
    p.folder.startsWith(name+"/")&&/^[a-f0-9]{32}\/login\/$/.test(p.folder.slice(name.length+1))&&Date.now()>=p.start&&Date.now()<p.start+7200000);
  stage="verify";
  const detail=()=>tcb(cfg,"fn detail "+name);
  let f=await detail();
  const normal=f=>f.Status==="Active"&&f.Type==="Event"&&f.Handler==="index.main"&&f.Triggers?.length===0;
  assert(normal(f));
  if(mode==="template"&&createHash("sha256").update(f.CodeInfo.replaceAll("\r","").trim()).digest("hex")==="8ffe4af1afe0de2c4f7088cb444fdfd80363ea22f31a5a5f1dd5e9cb47e20cca"){
    deploy();
    f=await detail();
  }
  assert(normal(f)&&f.CodeInfo.replaceAll("\r","").trim()===(await readFile(fn+"/index.js","utf8")).replaceAll("\r","").trim());
  if(mode==="desk")return desk(cfg,p);
  stage="anonymous deny";
  const r=await tcb(cfg,"fn invoke "+name);
  assert(r.InvokeResult===0&&!r.ErrMsg&&(typeof r.RetMsg==="string"?JSON.parse(r.RetMsg):r.RetMsg)?.denied);
  console.log("verified event + anonymous denial; expires Beijing",new Date(p.start+36000000).toISOString().slice(0,19));
  if(mode==="verify")return;
  stage="preview";
  const rebuild=mode==="home"||mode==="images"||mode==="cards";
  const out=rebuild?dir+"/"+mode:dir;
  if(rebuild){
    const files=await phone(cfg,coupons);
    await mkdir(out);
    for(const [key,data] of files)await save(out+"/phone/"+key,data);
  }
  await checkIdentity(out+"/phone");
  const dest=mode==="preview"?dir+"/preview-"+Date.now()+".png":out+"/preview.png";
  wx("preview --project "+out+"/phone --qr-format image --qr-output "+dest);
  assert((await readFile(dest)).length>500);
  console.log("preview ready");
}
run().catch(e=>{console.log(stage,e.name,e.status);process.exitCode=1;});
async function desk(cfg,p){
  const store=bannerStore(dir+"/versions");
  let saving=false;
  const {server}=startDesk(Date.now,{async exchange(item,signal){
    if(item.until>=p.start+7200000)throw Error();
    const local=dir+"/login/"+item.requestId;
    await save(local+"/current.json",JSON.stringify(item));
    await tcb(cfg,"storage upload "+local+" "+p.folder+" --times 2");
    while(!signal.aborted&&Date.now()<item.until){
      const list=await tcb(cfg,"storage list "+p.folder);
      for(const choice of ["reject","approve"])if(list.some(f=>f.key===p.folder+item.requestId+"-"+choice))return {...item,choice};
      await delay(1500);
    }
    return null;
  }},{
    read:()=>({...store.read(),cloudTrial:true,customSearch:coupons}),
    async save(draft){
      if(saving||draft.version!==store.read().version)return null;
      saving=true;
      try{
        assert(Date.now()<p.start+7200000);
        await publish(cfg,p,draft.items);
        return store.save(draft);
      }finally{saving=false;}
    }
  },coupons?trialCoupons(cfg,p.start+7200000):null);
  server.once("listening",()=>{
    const url="http://127.0.0.1:"+server.address().port+"/";
    console.log(url);
    if(process.argv[3]==="--open")spawn("explorer.exe",[url],{windowsHide:true,stdio:"ignore"}).on("error",()=>{});
  });
  setTimeout(()=>server.close(),p.start+7200000-Date.now());
}
