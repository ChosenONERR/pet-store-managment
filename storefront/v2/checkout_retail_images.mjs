// One approved update of the customer catalogue. Never deploy another role.
import {storeCloud} from "./checkout_p5_store_db.mjs";
import {snapshot,base} from "./checkout_p5_retail_snapshot.mjs";
import {sha} from "./cloud_catalog.mjs";
import {readFile,mkdir,readdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {setTimeout as delay} from "node:timers/promises";
import assert from "node:assert/strict";

let stage="snapshot";
try {
  const mode=process.argv[2];
  assert(process.argv.length===3 && ["check","activate","verify"].includes(mode));
  const {data}=await snapshot();
  assert.equal(await readFile(join(base,"daily",data.updatedAt+".ok"),"utf8"),sha(JSON.stringify(data)));
  const prior=join(base,"open01"),src=join(prior,"catalog"),out=join(base,"images01");
  const files=["catalogue.cjs","checkout_p5_retail.mjs","cloud_catalog.mjs","customer.json","index.js",
    "package.json","shelf_caller.cjs","shelf_reader.mjs","shop_index.mjs"];
  stage="package";
  assert.deepEqual((await readdir(src)).sort(),files);
  const pkg={};
  for(const file of files)pkg[file]=await readFile(join(src,file));
  assert.equal(sha(pkg["catalogue.cjs"]),"8036857ac2beaebc9f4bf1fd3a1d310a07252004bcc7cb369c9c702241ba2d84");
  pkg["catalogue.cjs"]=await readFile(new URL("./shelf_customer.cjs",import.meta.url));
  assert.equal(sha(pkg["catalogue.cjs"]),"a1b8809da76c0797d9b48c9591678b76847aa6cb5f1e63ade33a92e1e52ea12a");
  assert.deepEqual(pkg["index.js"],await readFile(new URL("./checkout_p5_retail_catalog.cjs",import.meta.url)));
  const {cli,pair}=await storeCloud(),cfg=JSON.parse(pkg["customer.json"]);
  assert(cfg.env===pair.env && cfg.appid===pair.appid && cfg.access==="customers" && cfg.root===data.root);
  const name="shelfCustomerStore";
  const scf=(op,x={})=>cli("api","scf",op,"--body",JSON.stringify({Namespace:pair.env,FunctionName:name,...x}));
  const version=async()=>(await scf("GetFunctionAddress")).CodeSha256;
  const read=async()=> {
    const {RetMsg}=await cli("fn","invoke",name,"-d",JSON.stringify({check:"retail_locked"}));
    const r=typeof RetMsg==="string"?JSON.parse(RetMsg):RetMsg;
    return r?.revision===data.revision && r.count===data.allowed.length;
  };
  const active=async()=>{
    const d=await cli("fn","detail",name);
    return d.Status==="Active" && d.CodeInfo.trim()===pkg["index.js"].toString().trim();
  };
  stage="live";
  const receipt=mode==="verify"?join(out,"receipt.json"):join(prior,"catalog.json");
  const expected=JSON.parse(await readFile(receipt,"utf8")).version;
  assert(expected && await version()===expected && await active() && await read());
  console.log("catalogue verified",data.allowed.length,new Date(data.updatedAt).toISOString());
  if(mode==="activate"){
    stage="archive";
    await mkdir(out);
    const save=(file,body)=>writeFile(join(out,file),body,{flag:"wx",mode:0o600});
    for(const file of files)await save(file,pkg[file]);
    const {stdout:zip}=await promisify(execFile)(join(process.env.SystemRoot,"System32/tar.exe"),
      ["-cf","-","--format","zip","-b","1","-C",out,...files],
      {encoding:"buffer",windowsHide:true,maxBuffer:8000000});
    const end=zip.lastIndexOf(Buffer.from("504b0506","hex"));
    assert(end>0 && zip.readUInt16LE(end+10)===files.length && await version()===expected);
    stage="update";
    await scf("UpdateFunctionCode",{InstallDependency:"TRUE",ZipFile:zip.subarray(0,end+22).toString("base64")});
    stage="readback";
    let ok=false;
    for(let i=0;i<14 && !ok;i++){
      await delay(4000);
      if(!await active().catch(()=>false))continue;
      const next=await version();
      if(!next || next===expected || !await read().catch(()=>false))continue;
      await save("receipt.json",JSON.stringify({version:next}));
      ok=true;
    }
    assert(ok);
    console.log("catalogue active and verified",data.allowed.length);
  }
} catch(e) {
  console.error("catalogue stopped",stage,e.name,e.stack?.match(/checkout_retail_images\.mjs:\d+/)?.[0]);
  process.exitCode=1;
}
