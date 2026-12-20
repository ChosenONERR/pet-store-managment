import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";

const approved = name => readFile(new URL("../../outputs/xingban_shelf_candidate/share-1.0.1-r5/phone/mini/"+name,import.meta.url));
const original = name => readFile("D:/pet_store/website/outputs/xingban_demo_contact_20261215/"+name);
const protectedFiles = ["brand.png","contact.js","contact.wxml","pages/guide.js","pages/guide.wxml"];
const cards = ["owner.js","owner.png"];

// Never execute a local contact file or include its contents in assertion errors.
export async function withIdentity(input, reference=approved, source=original) {
  const files = new Map(input);
  for (const name of protectedFiles) {
    const actual = files.get("mini/"+name);
    assert(actual && (await reference(name)).equals(Buffer.from(actual)), "验收包与已确认版本不符："+name);
  }
  for (const name of cards) {
    const data = await source(name);
    assert(data.length && data.equals(await reference(name)), "店主名片核对失败");
    files.set("mini/"+name,data);
  }
  let owner;
  try {
    const text = files.get("mini/owner.js").toString().trim();
    owner = JSON.parse(/^module\.exports\s*=\s*(\{.*\});$/.exec(text)[1]);
  } catch { throw new Error("店主名片格式错误"); }
  assert(owner?.phone && owner.wechat && owner.card==="/owner.png","店主名片不完整");
  const home = String(files.get("mini/pages/home.wxml"));
  assert(home.includes('bindtap="showVisitGift"') && home.includes('bindtap="copyGiftWechat"'),"缺少到店礼入口");
  assert([...files.values()].reduce((total,v)=>total+Buffer.byteLength(v),0)<2*1024*1024,"手机包超限");
  return files;
}

export async function checkIdentity(phone) {
  const files = new Map();
  for(const key of [...protectedFiles,...cards,"pages/home.wxml"])
    files.set("mini/"+key,await readFile(phone+"/mini/"+key));
  const verified=await withIdentity(files);
  for(const key of cards) assert(verified.get("mini/"+key).equals(files.get("mini/"+key)),"验收包缺少已确认名片");
}
