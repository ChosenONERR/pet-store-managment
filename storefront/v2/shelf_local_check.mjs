import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, writeFile, access } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { join,basename } from "node:path";
import { save, trialFiles } from "./shelf_trial.mjs";
import { digest, sha } from "./cloud_catalog.mjs";

const trial = new URL("../../outputs/xingban_shelf_cloud/",import.meta.url);
const json = async url => JSON.parse(await readFile(url,"utf8"));

export function validate(reply,expected) {
  if (reply.error) throw Error("核对失败："+(["cloud","identity","denied","catalog"].includes(reply.error) ? reply.error : "响应异常"));
  if (expected) {
    assert(reply.revision === expected && JSON.stringify(reply.found) === "[1,6,2,2980]","版本、价格或货架不符");
  } else assert(digest(reply.member),"未获得有效核对结果");
}

async function generate(config) {
  const dir = fileURLToPath(new URL("../xingban_trial_check/",trial));
  await mkdir(dir,{recursive:true});
  const folder = await mkdtemp(join(dir,config.mode.slice(2)+"-"));
  const files = {
    "project.config.json":JSON.stringify({appid:config.appid,projectname:"星伴·仅本机核对",compileType:"miniprogram",setting:{es6:true,urlCheck:true}}),
    "app.json":JSON.stringify({pages:["index"],window:{navigationBarTitleText:"星伴 · 内测核对"}}),
    "app.js":"App({});",
    "index.wxml":'<view style="padding:48rpx">{{status}}</view>',
    "index.js":await readFile(new URL("shelf_check_page.js",import.meta.url)),
    "check.js":"module.exports="+JSON.stringify(config)+";"
  };
  if (config.mode === "--smoke") files["source.js"]=await readFile(new URL("mini/source.js",trial));
  for(const [file,data] of Object.entries(files)) await writeFile(join(folder,file),data,{flag:"wx"});
  return folder;
}

export async function receive(config,launch=generate) {
  const server = createServer();
  server.requestTimeout = 5000;
  let timer;
  try {
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    const run = randomUUID(), expires = Date.now()+90000;
    const result = new Promise((resolve,reject)=>{
      timer = setTimeout(()=>reject(Error("本机核对超时")),90000);
      server.on("request",(req,res)=>{
        const rejectRequest=()=>res.writeHead(403).end();
        if(req.method!=="POST" || req.url!=="/check" ||
          req.headers.host!=="127.0.0.1:"+server.address().port) return rejectRequest();
        let line="";
        req.on("data",chunk=>{
          line += chunk;
          if(line.length>1024) req.destroy();
        });
        req.on("end",()=>{
          let msg;
          try { msg = JSON.parse(line); } catch { return rejectRequest(); }
          if(msg?.run !== run || Date.now()>=expires) return rejectRequest();
          res.writeHead(200,{"Content-Type":"application/json","Cache-Control":"no-store","Connection":"close"});
          if(msg.hello===true) return res.end(JSON.stringify({run}));
          res.end("{}",()=>resolve(msg));
        });
      });
    });
    await launch({...config,run,expires,port:server.address().port});
    return await result;
  } finally {
    clearTimeout(timer);
    server.close();
    server.closeAllConnections();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [mode,dir,env,flag] = process.argv.slice(2);
  assert(["--verify","--smoke"].includes(mode));
  const {appid,projectname}=await json(join(dir,"project.config.json"));
  const project=await json(new URL("project.config.json",trial));
  const probe=await json(new URL("probe/shelfTrial/trial.json",trial));
  assert(projectname==="星伴宠物生活馆" && project.appid===appid && probe.appid===appid &&
    probe.env===env && /^xingban-pet-[a-z0-9]{17}$/.test(env));
  let expected;
  if (mode==="--smoke") expected=sha(await readFile(new URL("functions/shelfTrial/catalog.json",trial)));
  else await access(new URL("functions/",trial)).then(()=>{throw Error("已有内测包，禁止覆盖")},e=>{if(e.code!=="ENOENT") throw e});
  let privatePath,reply;
  try {
    reply=await receive({mode,appid,env},async config=>{
      const folder=await generate(config);
      if(flag==="--local-only") {
        const path=join(folder,"project.private.config.json");
        await writeFile(path,JSON.stringify({setting:{urlCheck:false}}),{flag:"wx"});
        privatePath=path;
      }
      console.log("普通模式项目："+basename(folder));
    });
  } finally {
    if(privatePath) {
      const settings=await json(privatePath);
      settings.setting={...settings.setting,urlCheck:true};
      await writeFile(privatePath,JSON.stringify(settings,null,2));
      assert((await json(privatePath)).setting.urlCheck===true);
      console.log("核验项目请求域名校验已恢复");
    }
  }
  validate(reply,expected);
  if (!expected) await save(await trialFiles(appid,env,reply.member),"functions/");
  else console.log("已验证模拟版本、权限、分页、搜索、规格、货架、价格");
}
