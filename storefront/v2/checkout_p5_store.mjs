import {readFile,mkdir,mkdtemp,writeFile} from "node:fs/promises";
import {dirname,join} from "node:path";
import {pathToFileURL} from "node:url";
import {createRequire} from "node:module";
import {customerPhone} from "./shelf_customer.mjs";
import {settings} from "./shelf_private.mjs";
import {integratedPhone} from "./checkout_p5_cart_phone.mjs";
import {blockers} from "./checkout_p5_release_check.mjs";
import {applyFeedback} from "./checkout_p5_store_feedback.mjs";
import {checkedHistory} from "./checkout_baseline.mjs";
import {openPilot} from "./checkout_labels.mjs";

export async function verifiedShelf(){
  const {history}=await checkedHistory();
  const {raw,info}=history.at(-1);
  const record=JSON.parse(await readFile(new URL("../../outputs/checkout_p2_pilot01/trial.json",import.meta.url),"utf8"));
  const pilot=openPilot(record,history);
  const labels=record.data.labels.filter(({id,scene})=>pilot.resolve(scene).product?.id===id);
  if(!labels.length)throw Error("当前货架无已核对的实物码");
  return {raw,revision:info.revision,updatedAt:info.at,labels};
}

function installPicking(get,put,env){
  put("order_call.js",'const env='+JSON.stringify(env)+';\n'+`module.exports=async(op,fields={})=>{
    const {result}=await wx.cloud.callFunction({name:"checkoutStoreOrder",config:{env},data:{action:"assist",op,fields}});
    if(!result||result.denied||result.unavailable)throw Error("选购服务暂不可用，请稍后再试");
    if(result.error)throw Error(result.error);
    return result;
  };`);
  put("pick_cart.js",get("pick_cart.js").replace('const {find}=require("./sample");',"")
    .replace("const next={};","const latest=await source.quote(lines.map(r=>r.id));\n      if(!current())return;\n      if(before!==snapshot(app))throw Error('购物车已变化，请重新输入');\n      const next={};")
    .replace("const p=find(id);","const p=latest.get(id);"));
  put("order_view.js",get("order_view.js").replace('const sample=require("./sample");',"")
    .replace(/^const status=.*$/m,"").replace("remaining,status,receipt","remaining,receipt")
    .replace(/    let offset=0;[\s\S]*?for\(const p of page.items\)\{/,
      '    const key=query.trim().toLowerCase();\n    for(const p of this.goods.values()){\n      if(![p.name,p.spec,p.code].join(" ").toLowerCase().includes(key))continue;')
    .replace(/      offset=page.nextOffset;[\s\S]*?while\(offset!==null\);/,"")
    .replace("sample.find(id)","this.goods.get(id)"));
  put("pages/picker.js",get("pages/picker.js")
    .replace("picker,remaining,status,receipt","picker,remaining")
    .replace(/if\(!access.owner[\s\S]*?if\(access.owner\)this.search\(\);/,
      'if(!access.owner)throw Error("仅限店主使用");\n      this.goods=new Map(access.products.map(p=>[p.id,p]));\n      this.setData({owner:true,blocked:false,message:""});\n      this.search();')
    .replace("const {orders,links}","const {links}")
    .replace(/        orders:orders.map[\s\S]*?(?=        links:)/,"")
    .replace(/^      (simulate|cancel):.*$/gm,"")
    .replace("status[v.status]",'"请刷新选购码"'));
  put("pages/picker.wxml",get("pages/picker.wxml").replace(/^.*双微信验收.*$/m,""));
  put("pages/picker.json",get("pages/picker.json").replace("到店结算 · 模拟","代客选货"));
}

export async function storePhone({appid,env},{phone,wechat,cardImage}={}){
  if(!/^1[3-9]\d{9}$/.test(phone))throw Error("缺少门店电话");
  const shelf=await customerPhone({appid,env},"customers");
  const files=await integratedPhone({appid,env});
  if(typeof wechat!=="string"||!wechat.trim()||!Buffer.isBuffer(cardImage)||!cardImage.length)
    throw Error("缺少原门店微信或名片");
  files.set("mini/owner.png",cardImage);
  const get=k=>String(files.get("mini/"+k));
  const put=(k,v)=>files.set("mini/"+k,v);
  for(const k of files.keys())if(/^mini\/(pages\/access\.|sample\.js)/.test(k))files.delete(k);
  for(const k of ["project.config.json","mini/source.js","mini/need_guard.js","mini/pages/wish.js","mini/pages/wish.wxml"])
    files.set(k,shelf.get(k));
  put("source.js",get("source.js").replace('"shelfCustomer"','"shelfCustomerStore"').replace('"shelfWish"','"shelfWishStore"'));
  const app=JSON.parse(get("app.json"));
  app.pages=app.pages.filter(k=>!/^pages\/access$/.test(k));
  put("app.json",JSON.stringify(app));
  put("owner.js","module.exports="+JSON.stringify({phone,wechat,card:"/owner.png"})+";");
  put("basket.js",get("basket.js").replace('const { find } = require("./sample");',"const find=()=>null;"));
  put("cart_service.js",get("cart_service.js").replace("checkoutP5CartOrder","checkoutStoreOrder"));
  put("checkout_p5_cashier.js",get("checkout_p5_cashier.js").split("exports.wechatCashier")[0]+
    get("checkout_p5_cashier.js").slice(get("checkout_p5_cashier.js").indexOf("exports.cashier=")));
  put("checkout_lookup.js",'module.exports=async scene=>{const {result}=await wx.cloud.callFunction({name:"checkoutStoreOrder",config:{env:'+JSON.stringify(env)+'},data:{action:"lookup",scene}});if(!result?.id)return {state:"invalid"};const product=await getApp().source.detail(result.id);return product?{state:"ok",product}:{state:"removed"};};');
  installPicking(get,put,env);
  put("desk.js",get("desk.js").split("if(!initialized)")[0]+'throw Error("未知操作");};');
  const work=get("pages/workbench.js");
  put("pages/workbench.js",'Page({data:{ready:false},'+work.slice(work.indexOf("  async toggleCheckout"),work.indexOf("  async onShow()"))+
    'back(){wx.navigateBack();},onHide(){this.visit=null;},onUnload(){this.onHide();},async onShow(){const visit=this.visit={};this.setData({ready:false,hint:"核对店主身份…"});try{const r=await require("../desk")("overview");if(!r.owner)throw Error();if(visit===this.visit)this.setData({ready:true,checkout:r.checkout,control:r.control});}catch{if(visit===this.visit)this.setData({hint:"无法核对店主身份，请返回重试。"});}}});');
  put("pages/workbench.wxml",get("pages/workbench.wxml").replace(/<view wx:if="{{pairing}}"[\s\S]*?(?=<button bindtap="manage")/,""));
  put("pages/cart.js",get("pages/cart.js").replace(/^  access\(\).*$/m,"").replace(/this.data.local \? data : .* \+ data/,"data")
    .replace("...patch, grouped,","...patch, grouped, stockTime:this.details.stockTime||'',"));
  put("pages/cart.wxml",get("pages/cart.wxml").replace("{{local?'内测商品':'模拟商品'}}","门店商品").replace('<view class="cart-tools">','<view wx:if="{{stockTime}}">库存参考 · {{stockTime}}</view><view class="cart-tools">'));
  put("pages/home.wxml",get("pages/home.wxml").replace(/^.*模拟货架.*$/m,"").replace("模拟领券","领取"));
  put("pages/catalog.js",get("pages/catalog.js").replace("预览未配置联系方式","请到店咨询"));
  put("pages/catalog.wxml",get("pages/catalog.wxml").replace("模拟商品 · 仅供试用","库存待更新"));
  put("pages/coupons.json",get("pages/coupons.json").replace(" · 模拟",""));
  put("pages/coupons.wxml",get("pages/coupons.wxml").replace(/^.*验收模拟.*$/m,"").replace("试领","领取"));
  put("wallet.js",get("demo_wallet.js").replaceAll("模拟",""));
  files.delete("mini/demo_wallet.js");
  for(const [k,v] of files)if(k.endsWith(".js"))files.set(k,String(v).replaceAll("demo_wallet","wallet"));
  applyFeedback(files);
  const issues=blockers(files);
  if(issues.length)throw Error(issues.join("；"));
  return files;
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  const {phone,wechat}=createRequire(import.meta.url)("../../outputs/xingban_shelf_cloud/mini/owner.js");
  const cardImage=await readFile(new URL("../../outputs/xingban_shelf_cloud/mini/owner.png",import.meta.url));
  const files=await storePhone(await settings(),{phone,wechat,cardImage});
  const root=join(await mkdtemp("outputs/checkout_store_"),"phone");
  for(const [k,v] of files){
    const path=join(root,k);
    await mkdir(dirname(path),{recursive:true});
    await writeFile(path,v,{flag:"wx",mode:0o600});
  }
  console.log(root);
}
