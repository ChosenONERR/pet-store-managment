// Local blockers only. A clean scan does not authorize upload or release.
import {readFile,readdir} from "node:fs/promises";
import {join,resolve} from "node:path";
import {pathToFileURL} from "node:url";

export function blockers(files){
  const all=[...files].filter(([k])=>/\.(js|json|wxml)$/.test(k)).map(([,v])=>v).join("\n");
  const app=JSON.parse(files.get("mini/app.json"));
  const issues=[];
  const page=(name,ext="wxml")=>files.get("mini/pages/"+name+"."+ext)||"";
  if(!page("cart").includes('bindtap="helpPick"')||!page("cart").includes('bindtap="scanNext"')||
    !page("workbench").includes('bindtap="pick"')||!app.pages?.includes("pages/picker")||
    !page("picker").includes('bindtap="invite"')||!files.get("mini/pick_cart.js")?.includes("source.quote"))
    issues.push("扫码加购或店主帮选不完整");
  if(!files.get("mini/contact.wxml")?.includes("quick wx-icon")||
    !files.get("mini/contact.js")?.includes("contactOpen: true")||!page("home").includes("copyGiftWechat")||
    !page("cart").includes('bindtap="openContact"'))issues.push("门店联系方式或到店礼入口不完整");
  if(!page("wish").includes("<textarea")||!files.get("mini/source.js")?.includes("shelfWish"))
    issues.push("缺少真实心愿单");
  if(!files.get("mini/shop_privacy.wxss")?.startsWith(".shop-privacy-link{"))issues.push("隐私链接样式未限定范围");
  if(!app.pages?.includes("pages/orders")||!files.has("mini/pages/orders.js")||
    !/\.requestPayment\s*\(/.test(all)||/暂不支持在线支付/.test(all))issues.push("未完整接入订单与微信支付");
  if(!/shelfCustomer/.test(files.get("mini/source.js")||""))issues.push("未使用正式货架读取入口");
  if(/模拟付款|模拟商品|一分实付|不扣款|仅本次双微信|验收券|checkoutP\d\w*Trial|p4:cloud-demo|本次不开放代选/.test(all))
    issues.push("含模拟、验收或限时入口");
  if(!app.usingComponents?.["shop-privacy"]||!files.get("mini/shop_privacy.js")?.includes("wx.openPrivacyContract")||
    ["cart","wish"].some(p=>!files.get("mini/pages/"+p+".wxml")?.includes("<shop-privacy")))
    issues.push("隐私指引入口不完整");
  if(/BEGIN (?:RSA )?PRIVATE KEY|apiV3Key|appSecret|wx-server-sdk/i.test(all))issues.push("客户端含服务端专用配置或依赖");
  return issues;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{
    const root=resolve(process.argv[2],"mini"),files=new Map();
    for(const key of await readdir(root,{recursive:true})){
      if(/\.(js|json|wxml|wxss)$/.test(key))files.set("mini/"+key.replaceAll("\\","/"),await readFile(join(root,key),"utf8"));
    }
    const issues=blockers(files);
    console.log(issues.length?issues.join("；"):"未发现已知静态阻断；仍需后台和真机核验");
    if(issues.length)process.exitCode=1;
  }catch{console.error("请指定含 mini 的手机项目目录");process.exitCode=2;}
}
