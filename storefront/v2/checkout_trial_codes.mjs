// Private desktop tool only. No secrets on the command line, in files or in logs.
import {snapshot} from "./checkout_p5_retail_snapshot.mjs";
import {mkdtemp,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";
import {createInterface} from "node:readline/promises";
import {Writable} from "node:stream";

export function samples({data,labels}){
  const allowed=new Set(data.allowed);
  const bindings=new Map(labels.map(({id,scene})=>[id,scene]));
  const selected=new Map();
  for(const p of JSON.parse(data.raw).rows){
    const code=String(p.code).replace(/^kw/i,"");
    const scene=bindings.get(p.id);
    if(!allowed.has(p.id)||!/^t2_[\w-]{20}$/.test(scene)||!/^([1-6])\d{3}$/.test(code)||
       p.quantity<1||!p.gallery?.length||p.minimum>1||!(p.discountPrice||p.originalPrice))continue;
    const slot=code[0];
    if(!selected.has(slot)||p.quantity>selected.get(slot).quantity)
      selected.set(slot,{code,scene,quantity:p.quantity});
  }
  const rows=[...selected.values()].sort((a,b)=>a.code.localeCompare(b.code)).slice(0,5);
  if(rows.length!==5||new Set(rows.map(p=>p.scene)).size!==5)throw Error();
  return rows;
}

export async function masked(prompt="请先在微信后台确认本轮版本已设为体验版。否则请关闭窗口。"){
  if(!process.stdin.isTTY || !process.stdout.isTTY)throw Error();
  const input=createInterface({input:process.stdin,terminal:true,
    output:new Writable({write(_s,_encoding,done){done();}}),historySize:0});
  try{
    console.log(prompt);
    process.stdout.write("本机输入小程序 AppSecret 并回车（不显示、不保存；空回车取消）：");
    return (await input.question("")).trim();
  }finally{input.close();console.log();}
}

export async function generate(appid,secret,items,send=fetch){
  if(!/^wx[a-f0-9]{16}$/.test(appid)||!/^[\w-]{16,128}$/.test(secret)||items.length!==5)throw Error();
  async function post(path,body){
    const r=await send("https://api.weixin.qq.com/"+path,{method:"POST",redirect:"error",
      headers:{"Content-Type":"application/json"},body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
    if(!r.ok)throw Error();
    return r;
  }
  const auth=await (await post("cgi-bin/stable_token",
    {grant_type:"client_credential",appid,secret,force_refresh:false})).json();
  if(!auth.access_token)throw Object.assign(Error(),{code:auth.errcode});
  const out=[];
  for(const {scene,code} of items){
    const r=await post("wxa/getwxacodeunlimit?access_token="+encodeURIComponent(auth.access_token),
      {page:"pages/cart",scene,env_version:"trial",check_path:true,width:640});
    const bytes=Buffer.from(await r.arrayBuffer());
    const ext=bytes.subarray(0,3).toString("hex")==="ffd8ff"?"jpg":
      bytes.subarray(0,8).toString("hex")==="89504e470d0a1a0a"?"png":null;
    if(!ext)throw Object.assign(Error(),{code:JSON.parse(bytes.toString()).errcode});
    if(bytes.length<1024||out.some(x=>x.bytes.equals(bytes)))throw Error();
    out.push({name:"KW"+code+"."+ext,bytes});
  }
  return out;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const mode=process.argv[2];
    if(process.argv.length!==3||!["--check","--trial"].includes(mode))throw Error();
    const batch=await snapshot(),items=samples(batch);
    console.log("已核实 5 个货号：",items.map(s=>s.code).join("、"));
    if(mode==="--trial"){
      const secret=await masked();
      if(secret){
        const files=await generate(batch.cfg.appid,secret,items);
        const dir=await mkdtemp(resolve("outputs/checkout_scan_labels01/trial_"));
        for(const {name,bytes} of files)await writeFile(join(dir,name),bytes,{flag:"wx",mode:0o600});
        console.log("请使用体验成员微信扫一扫，仅测试，不印刷。目录：",dir);
      }
    }
  }catch(e){
    console.error("未完成，请检查当天货架快照、网络及本机授权。",Number.isInteger(e.code)?"微信错误码："+e.code:"");
    process.exitCode=1;
  }
}
