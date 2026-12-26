// Read-only local check. Do not print file contents, identity values or hashes.
import {readdir,readFile,lstat} from "node:fs/promises";
import {join} from "node:path";
import {pathToFileURL} from "node:url";
import {createRequire} from "node:module";
import {settings} from "./shelf_private.mjs";
import {storePhone,verifiedShelf} from "./checkout_p5_store.mjs";
import {applyFeedback} from "./checkout_p5_store_feedback.mjs";

export function changedFiles(reference,candidate){
  const keys=new Set([...reference.keys(),...candidate.keys()]);
  return [...keys].filter(k=>!reference.has(k)||!candidate.has(k)||
    !Buffer.from(reference.get(k)).equals(Buffer.from(candidate.get(k)))).sort();
}

async function readPhone(root){
  const files=new Map();
  async function visit(prefix){
    for(const name of await readdir(join(root,prefix))){
      const key=prefix?prefix+"/"+name:name;
      const path=join(root,key);
      const stat=await lstat(path);
      if(stat.isDirectory())await visit(key);
      else if(stat.isFile())files.set(key,await readFile(path));
      else throw Error("unexpected link");
    }
  }
  await visit("");
  return files;
}

async function check(){
  const cfg=await settings();
  const contact=createRequire(import.meta.url)("../../outputs/xingban_shelf_cloud/mini/owner.js");
  const cardImage=await readFile(new URL("../../outputs/xingban_shelf_cloud/mini/owner.png",import.meta.url));
  const reference=await readPhone("outputs/checkout_store_loI6Ww/phone");
  // Replay only the two service names and the scoped final phone feedback.
  const original=reference.get("mini/source.js").toString();
  for(const name of ["shelfCustomer","shelfWish"])
    if(original.split('"'+name+'"').length!==2)throw Error("source");
  reference.set("mini/source.js",original.replace('"shelfCustomer"','"shelfCustomerStore"')
    .replace('"shelfWish"','"shelfWishStore"'));
  applyFeedback(reference);
  const expected=await storePhone(cfg,{...contact,cardImage});
  const changes=changedFiles(reference,expected);
  if(changes.length){
    console.error("当前代码与修复后的本地基线不同，暂停：",changes.join(", "));
    process.exitCode=1;
    return;
  }
  if(process.argv[2]){
    const diff=changedFiles(reference,await readPhone(process.argv[2]));
    if(diff.length){
      console.error("待交付包不同，暂停：",diff.join(", "));
      process.exitCode=1;
      return;
    }
  }
  console.log("按两处服务名及真机反馈变更比对，其余逐字节一致，文件数",reference.size);
  const pair=JSON.parse(await readFile("outputs/checkout_p4_live02/server/functions/checkoutP4PickTrial/policy.json","utf8"));
  if(pair.owner!==cfg.member||pair.env!==cfg.env||pair.appid!==cfg.appid||
    !/^[a-f0-9]{64}$/.test(pair.guest)||!/^[a-f0-9]{32}$/.test(pair.identityBatch))throw Error("binding");
  const shelf=await verifiedShelf();
  if(shelf.updatedAt>Date.now()||Date.now()-shelf.updatedAt>=30*3600000)throw Error("stale");
  console.log("本地双微信绑定与快照有效，价签数",shelf.labels.length,"；非云端验证或提审许可");
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)
  check().catch(()=>{console.error("无法确认本地基线、双微信绑定或货架，请勿交付");process.exitCode=1;});
