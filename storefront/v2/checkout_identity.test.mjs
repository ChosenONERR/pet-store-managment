import test from "node:test";
import assert from "node:assert/strict";
import {cameraDemo} from "./checkout_camera.mjs";
import {withIdentity} from "./checkout_identity.mjs";

test("游客包不带名片，店主验收包保留到店导航、电话、复制微信、店标和到店礼",async()=>{
  const demo=await cameraDemo();
  const owner={phone:"test-phone",wechat:"test-wechat",card:"/owner.png"};
  const reference=name=>Buffer.from(name==="owner.png"?"mock":name==="owner.js"?
    "module.exports = "+JSON.stringify(owner)+";":demo.get("mini/"+name));
  const files=await withIdentity(demo,reference,reference);
  assert(!demo.has("mini/owner.png"));
  assert(!demo.get("mini/owner.js").includes(owner.phone));
  const module={}, calls=[];
  const wx={makePhoneCall:o=>calls.push(o.phoneNumber),setClipboardData:o=>calls.push(o.data),
    openLocation:o=>calls.push(o.name)};
  new Function("module","require","wx",files.get("mini/contact.js"))(module,()=>owner,wx);
  const contact=module.exports;
  assert(contact.available);
  contact.methods.dial();
  contact.methods.copyWechat();
  contact.methods.navigate();
  assert.deepEqual(calls,[owner.phone,owner.wechat,contact.store.name]);
  const template=files.get("mini/contact.wxml");
  for(const action of ["dial","copyWechat","navigate"])assert(template.split('name="storeInfo"')[1].includes('bindtap="'+action+'"'));
  assert(template.includes('src="/brand.png"'));
  assert(files.get("mini/pages/guide.js").includes("hasContact:contact.available"));
  assert(files.get("mini/pages/guide.wxml").includes('is="storeInfo"'));
  assert(files.get("mini/pages/home.wxml").includes("showVisitGift"));
  await assert.rejects(withIdentity(demo,reference,()=>Buffer.from("wrong")));
  const broken=new Map(demo);
  broken.delete("mini/brand.png");
  await assert.rejects(withIdentity(broken,reference,reference));
});
