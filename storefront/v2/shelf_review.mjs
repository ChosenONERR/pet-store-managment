// Offline only. A matching client is not evidence of reviewer access.
import {readFile, readdir, lstat} from "node:fs/promises";
import {join, sep} from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {settings} from "./shelf_private.mjs";
import {customerPhone, currentBatch} from "./shelf_customer.mjs";

const root=fileURLToPath(new URL("../../outputs/xingban_shelf_candidate/",import.meta.url));
const json=async file=>JSON.parse(await readFile(file,"utf8"));
const check=ok=>{if(!ok)throw Error("mismatch")};

export function restrictedRoutes(cfg,policies){
  return ["shelfCustomer","shelfWish"].filter(name=>{
    const p=policies[name];
    check(p.appid===cfg.appid && p.env===cfg.env);
    if(p.access==="customers" && !("members" in p))return false;
    check(p.access==="members" && Array.isArray(p.members) && p.members.length===1 &&
      p.members[0]===cfg.member);
    return true;
  });
}

export async function verifyPhone(dir,expected){
  check(!(await lstat(dir)).isSymbolicLink());
  let count=0, bytes=0;
  for(const rel of await readdir(dir,{recursive:true})){
    const name=rel.split(sep).join("/");
    const path=join(dir,rel);
    const stat=await lstat(path);
    check(!stat.isSymbolicLink());
    if(stat.isDirectory()){
      check([...expected.keys()].some(k=>k.startsWith(name+"/")));
      continue;
    }
    check(stat.isFile() && expected.has(name));
    const data=await readFile(path);
    check(data.equals(Buffer.from(expected.get(name))));
    count++;
    if(name.startsWith("mini/"))bytes+=data.length;
  }
  check(count===expected.size);
  return bytes;
}

async function review(){
  const cfg=await settings(), {info}=await currentBatch(cfg);
  const active=await json(join(root,"active.json"));
  check([active.phone,active.dir].every(dir=>/^\d{13}-[a-f0-9-]{36}$/.test(dir)));
  check(active.revision===info.revision && active.at===info.at);
  const phone=await customerPhone(cfg,active.access);
  for(const file of ["owner.js","owner.png"])
    phone.set("mini/"+file,await readFile(join("D:/pet_store/website/outputs/xingban_demo_contact_20261215",file)));
  const bytes=await verifyPhone(join(root,active.phone,"phone"),phone);
  const source=phone.get("mini/source.js");
  check(source.includes('name: "shelfCustomer"') && source.includes('name:"shelfWish"') &&
    !source.includes("shelfGuest"));
  const guests=(await readdir(root)).filter(d=>/^guest-[a-f0-9]{32}$/.test(d));
  check(guests.length===1);
  const accepted=join(root,guests[0],"acceptance");
  check((await lstat(join(accepted,"shop.verified"))).isFile());
  const guest=await json(join(accepted,"server/functions/shelfGuest/customer.json"));
  check(Number.isSafeInteger(guest.start) && guest.env===cfg.env && guest.appid===cfg.appid);
  const expectedGuest=await customerPhone(cfg);
  for(const name of ["mini/owner.js","mini/owner.png"]) expectedGuest.set(name,phone.get(name));
  expectedGuest.set("mini/source.js",expectedGuest.get("mini/source.js").replace('name: "shelfCustomer"','name: "shelfGuest"')
    .replace('name:"shelfWish"','name:"shelfGuest"')
    .replace("petstar:shelfCustomer:", "petstar:shelfGuest:"+guest.start+":"));
  await verifyPhone(join(accepted,"phone"),expectedGuest);
  const policies={};
  for(const name of ["shelfCustomer","shelfWish"]){
    const batch=name==="shelfCustomer"?active.dir:active.phone;
    policies[name]=await json(join(root,batch,"server/functions",name,"customer.json"));
  }
  check(policies.shelfCustomer.revision===info.revision && policies.shelfCustomer.updatedAt===info.at);
  const restricted=restrictedRoutes(cfg,policies);
  check(restricted.length===(active.access==="customers"?0:2));
  console.log("已按各自模板核对验收包、候选页面、入口和缓存。",{
    pages:JSON.parse(phone.get("mini/app.json")).pages.length,files:phone.size-1,
    bytes,cards:info.cards,batch:info.day,restricted});
  if(restricted.length){
    console.log("仍限店主，不能作为审核人员可访问的版本。");
    process.exitCode=2;
  }else console.log("请另行核对实际云端权限、自动同步、平台配置及真机访问。");
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url)
  review().catch(()=>{console.error("离线核对失败，请核对候选包、验收包、商品批次与配置。");process.exitCode=1;});
