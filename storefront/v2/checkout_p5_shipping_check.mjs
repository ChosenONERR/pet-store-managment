// One-time status-only function, deployed via DevTools for permissions.openapi registration.
import assert from "node:assert/strict";
import {join,resolve} from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {readFile,writeFile,mkdir} from "node:fs/promises";
import {storeCloud} from "./checkout_p5_store_db.mjs";
const name="checkoutStoreShipping",mode=process.argv[2];
const folder=resolve("outputs/checkout_store_retail01/shipping03"),dir=join(folder,name);
const read=async p=>JSON.parse(await readFile(p,"utf8"));
let stage="preflight";
async function main(){
  assert(["install","check"].includes(mode));
  const {cli,api,pair,access}=await storeCloud();
  const {env,appid}=pair;
  assert((await read("outputs/checkout_store_F4XCox/phone/project.config.json")).appid===appid);
  const rules=JSON.parse((await api("DescribeSecurityRule",{ResourceType:"FUNCTION"})).Rule);
  assert(!rules[name]&&rules["*"].invoke==="auth != null && auth.loginType != 'ANONYMOUS'"&&await access()==="ADMINONLY");
  const src=await readFile(new URL("checkout_p5_shipping.cjs",import.meta.url),"utf8");
  const files={"index.js":src,"binding.json":JSON.stringify({env,appid,access:"members",members:[pair.owner]}),
    "shelf_caller.cjs":await readFile(new URL("shelf_caller.cjs",import.meta.url),"utf8"),
    "config.json":JSON.stringify({permissions:{openapi:["wxa.sec.order.isTradeManaged"]}}),
    "package.json":JSON.stringify({name:"store-shipping",version:"1.0.0",main:"index.js",private:true,
      dependencies:{"wx-server-sdk":"3.0.1","sax":"1.8.1"},overrides:{sax:"1.8.1"}})};
  if(mode==="install"){
    const list=await cli("fn","list","--limit","100");
    assert(list.TotalCount===list.Functions.length&&list.Functions.some(f=>f.FunctionName===name));
    const previous=await cli("fn","detail",name);
    assert(!previous.Triggers?.length&&previous.Status==="Active"&&previous.CodeInfo.trim()===
      (await readFile(join(folder,"../shipping02",name,"index.js"),"utf8")).trim());
    assert(/^wx[a-f0-9]{16}$/.test(appid)&&/^[a-z0-9-]+$/.test(env)&&/^[a-zA-Z]:[a-zA-Z0-9_/\\.\-]+$/.test(dir));
    stage="prepare";
    await mkdir(folder);
    await mkdir(dir);
    for(const [k,v] of Object.entries(files))await writeFile(join(dir,k),v,{flag:"wx",mode:0o600});
    stage="devtools";
    await promisify(execFile)("cmd.exe",["/d","/c","D:\\Tencent\\微信web开发者工具\\cli.bat cloud functions deploy --env "+env+" --paths "+dir+" --appid "+appid+" --remote-npm-install"],
      {timeout:140000,windowsHide:true});
  }
  stage="readback";
  for(const [k,v] of Object.entries(files))assert((await readFile(join(dir,k),"utf8"))===v);
  const fn=await cli("fn","detail",name);
  assert(fn.Status==="Active"&&!fn.Triggers?.length&&fn.CodeInfo.trim()===src.trim());
  stage="status";
  const r=await cli("fn","invoke",name,"-d",JSON.stringify({check:"shipping_status"}));
  const result=typeof r.RetMsg==="string"?JSON.parse(r.RetMsg):r.RetMsg;
  console.log({code:Number.isInteger(result?.code)?result.code:null,managed:typeof result?.managed==="boolean"?result.managed:null,denied:!!result?.denied,hint:result?.hint,detail:result?.detail,words:result?.words});
  if(result?.managed!==true||result.code!==0)process.exitCode=1;
}
main().catch(e=>{
  const message=String(e.stderr??"")+" "+String(e.stdout??"");
  const hint=message.match(/invalid appid|not login|no permission|not found|无权限|未登录|无效|未关联|未开通|未找到|环境不存在|超时|服务端错误/i)?.[0];
  console.error("shipping stopped",stage,e.code??e.name,hint,e.stack?.match(/shipping_check\.mjs:\d+/)?.[0]);
  process.exitCode=1;
});
