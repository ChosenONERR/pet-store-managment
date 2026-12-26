// Explicit local print run only. No modifications to the store or the code bindings.
import {readFile,writeFile,mkdir,readdir} from "node:fs/promises";
import {join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {spawnSync} from "node:child_process";
import assert from "node:assert/strict";
import {setTimeout as delay} from "node:timers/promises";
import {snapshot,base,extraDir,extraCodes,dailyReceipt} from "./checkout_p5_retail_snapshot.mjs";
import {masked} from "./checkout_trial_codes.mjs";
import {sha} from "./cloud_catalog.mjs";
import saleUnit from "./checkout_unit.js";

const supplement=process.argv[4]==="kw5131";
const root=resolve(supplement?"D:/pet_store/website/outputs/checkout_scan_labels01/kw5131_5133":"outputs/checkout_scan_labels01/release_01"),codes=join(root,"codes");
const mode=process.argv[2],python=process.argv[3];
const exclusive={flag:"wx",mode:0o600};
let phase="参数";
async function batch(){
  phase="核对正式价签和当日同步回执";
  const {cfg,data,labels}=await snapshot();
  const extended=labels.length===768;
  const dir=extended?extraDir:join(base,"open01");
  if(supplement)assert(extended);
  if(extended){
    const verified=JSON.parse(await readFile(join(dir,"verified.json"),"utf8"));
    assert(verified.labels===sha(JSON.stringify(labels)));
  }
  const live=JSON.parse(await readFile(join(dir,"order/policy.json"),"utf8"));
  assert(live.live&&live.policy.appid===cfg.appid&&/^wx[a-f0-9]{16}$/.test(cfg.appid));
  assert.deepEqual(labels,live.labels);
  assert.equal(labels.length,extended?768:765);
  await dailyReceipt(data);
  const doc=JSON.parse(data.raw),byId=new Map(doc.rows.map(row=>[row.id,row]));
  const rows=(supplement?labels.slice(765):labels.slice(0,765)).map(({id,scene})=>{
    const p=byId.get(id),kw=p.code,cents=Math.round((p.discountPrice??p.originalPrice)*100);
    assert(data.allowed.includes(id)&&/^[1-6]\d{3}$/.test(kw)&&+kw[0]===p.shelf);
    assert(/^t2_[\w-]{20}$/.test(scene)&&Number.isSafeInteger(cents)&&cents>0);
    return {kw,scene,cents,shelf:p.shelf,category:p.category,name:p.name,spec:p.spec||"",
      unit:saleUnit(p),minimum:p.minimum||1,image:join(codes,"KW"+kw+".jpg")};
  }).sort((a,b)=>a.kw.localeCompare(b.kw));
  if(supplement){
    assert.deepEqual(rows.map(r=>r.kw),extraCodes);
    for(const r of rows){
      assert(r.shelf===5&&r.minimum===1&&r.name.includes("108g/袋"));
      r.title=["牛肉棒","牛肉粒","鸡肉条"][extraCodes.indexOf(r.kw)];
      assert(r.name.startsWith("【"+r.title+"】"));
      r.variant="108g/袋";
      r.unit="袋";
    }
  }
  for(const k of ["kw","scene"])assert.equal(new Set(rows.map(x=>x[k])).size,supplement?3:765);
  const job={day:doc.date,rows:rows.map(({scene,...row})=>row),color:true,wechat:true};
  const key=sha(JSON.stringify([cfg.appid,"pages/cart","release",rows.map(r=>[r.kw,r.scene])]));
  console.log("已对照正式绑定、货架和售价",doc.date,rows.length,"张");
  return {appid:cfg.appid,rows,key,job};
}
async function post(path,body){
  assert(path.startsWith("/")&&!path.startsWith("//"));
  for(let attempt=0;attempt<5;attempt++){
    try{
      const r=await fetch("https://api.weixin.qq.com"+path,{method:"POST",redirect:"error",
        headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(20000)});
      if(!r.ok){
        const data=await r.json().catch(()=>null);
        throw Object.assign(Error(),{status:r.status,wxCode:data?.errcode});
      }
      const bytes=Buffer.from(await r.arrayBuffer());
      if(bytes[0]===255&&bytes[1]===216&&bytes.at(-2)===255&&bytes.at(-1)===217&&bytes.length>1024)return bytes;
      const data=JSON.parse(bytes.toString());
      if(data.errcode)throw Object.assign(Error(),{wxCode:data.errcode});
      return data;
    }catch(e){
      if(attempt===4 || (e.wxCode && e.wxCode!==-1) ||
        (e.status && e.status<500 && ![408,429].includes(e.status)))throw e;
      await delay(1000*2**attempt);
    }
  }
}
async function issue({appid,rows,key}){
  phase="核对已完成的正式码";
  if(mode==="--issue")await mkdir(codes,{recursive:true});
  const entries=new Set(await readdir(codes)),missing=[],digests=new Set();
  for(const row of rows){
    const name="KW"+row.kw+".jpg";
    if(!entries.has(name)&&!entries.has(name+".ok")){missing.push(row);continue;}
    const digest=sha(await readFile(row.image));
    assert.equal(await readFile(row.image+".ok","utf8"),sha(key+":"+row.kw+":"+digest));
    assert(!digests.has(digest));
    digests.add(digest);
  }
  console.log("已核验",digests.size,"张，待生成",missing.length,"张");
  if(!missing.length)return;
  assert(mode==="--issue");
  phase="获取微信凭证";
  const secret=await masked("只生成正式版商品码，不发布小程序。1.1.0 上线后再试扫自动加购。");
  if(!/^[\w-]{16,128}$/.test(secret))throw Error();
  const auth=await post("/cgi-bin/stable_token",{grant_type:"client_credential",appid,secret,force_refresh:false});
  assert(auth.access_token);
  phase="生成微信正式码";
  for(let i=0;i<missing.length;i+=5){
    const results=await Promise.allSettled(missing.slice(i,i+5).map(async row=>{
      const bytes=await post("/wxa/getwxacodeunlimit?access_token="+encodeURIComponent(auth.access_token),
        {page:"pages/cart",scene:row.scene,env_version:"release",check_path:true,width:640});
      assert(Buffer.isBuffer(bytes));
      const digest=sha(bytes);
      assert(!digests.has(digest));
      digests.add(digest);
      await writeFile(row.image,bytes,exclusive);
      await writeFile(row.image+".ok",sha(key+":"+row.kw+":"+digest),exclusive);
    }));
    const fail=results.find(r=>r.status==="rejected");
    if(fail)throw fail.reason;
    if(i%25===0||i+5>=missing.length)console.log("正式码进度",digests.size,"/",rows.length);
    await delay(100);
  }
  assert.equal(digests.size,rows.length);
}
function render(job,preview){
  phase=preview?"排版预检":"生成及校验打印 PDF";
  const p=spawnSync(python,["-B",fileURLToPath(new URL("checkout_release_labels.py",import.meta.url)),
    root,preview?"check":"print"],{input:JSON.stringify(job),encoding:"utf8",windowsHide:true});
  if(p.status!==0){
    console.error(p.error?.code||p.stderr?.split("\n").filter(Boolean).at(-1)?.slice(0,100));
    throw Error();
  }
  console.log(p.stdout.trim());
}
try{
  assert(["--check","--issue","--print"].includes(mode)&&python&&process.argv.length===(supplement?5:4));
  const b=await batch();
  render(b.job,true);
  if(mode!=="--check"){
    await issue(b);
    render(b.job,false);
    console.log("打印件目录",root);
  }
}catch(e){
  console.error("已暂停："+phase,Number.isInteger(e.status)?"HTTP "+e.status:"",
    Number.isInteger(e.wxCode)?"微信错误码 "+e.wxCode:"",e.stack?.match(/checkout_release_labels.mjs:\d+/)?.[0]||"");
  process.exitCode=1;
}
