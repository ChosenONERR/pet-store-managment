import test from "node:test";
import assert from "node:assert/strict";
import {integratedPhone} from "./checkout_p5_cart_phone.mjs";
import {blockers} from "./checkout_p5_release_check.mjs";

test("隐私入口仅主动点击打开，旧微信有提示，带模拟货架的包不准上线",async()=>{
  const files=await integratedPhone({appid:"wx"+"1".repeat(16),env:"offline-privacy"});
  const issues=blockers(files);
  assert.doesNotMatch(files.get("mini/pages/guide.wxml"),/暂不支持在线支付|联系店主结算/);
  assert.match(files.get("mini/pages/guide.wxml"),/购物车结算/);
  assert.ok(issues.includes("未使用正式货架读取入口"));
  assert.ok(!issues.includes("隐私指引入口不完整"));
  let open,opened=0,failed=0;
  const wx={showModal(){failed++;}};
  new Function("Component","wx",files.get("mini/shop_privacy.js"))(c=>open=c.methods.open,wx);
  assert.equal(failed,0);
  open();
  assert.equal(failed,1);
  wx.openPrivacyContract=({fail})=>{opened++;fail();};
  open();
  assert.equal(opened,1);
  assert.equal(failed,2);
  files.delete("mini/pages/wish.wxml");
  assert.ok(blockers(files).includes("隐私指引入口不完整"));
});
