// P2 tourist build only. The phone must never contain the store's pilot registry.
import assert from "node:assert/strict";
import {mkdir,readFile,writeFile} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {build} from "./shelf_build.mjs";
import {withSharing} from "./shelf_share.mjs";

const panel=`  <view class="scan-strip">
    <view class="scan-action" aria-role="button" aria-disabled="{{scanning}}" bindtap="scanNext" hover-class="scan-press">
      <view class="scan-frame"><view></view></view>
      {{scanning?'正在扫码…':units?'继续扫码':'扫码加购'}}
    </view>
    <view class="scan-side">
      <view class="scan-info">{{scanMessage || '对准货架上的商品码'}}</view>
      <view class="scan-links">
        <view wx:if="{{canUndo}}" bindtap="undoScan" aria-role="button">撤销上次</view>
        <view bindtap="browse" aria-role="button">手动找货 ›</view>
      </view>
    </view>
  </view>
  <block wx:if="{{scanItem}}">
    <view class="mask" catchtap="closeScan" catchtouchmove="stopScanScroll"></view>
    <view class="sheet spec-sheet scan-sheet" style="max-height:calc(100vh - {{nav.height || 68}}px)">
      <view class="scan-head">
        <view class="heading">{{scanItem.name}}</view>
        <view class="exit" aria-role="button" bindtap="closeScan">关闭</view>
      </view>
      <view class="sheet-content">
        <view class="product-main"><product-cover sku="{{scanItem.id}}" large="{{true}}"/></view>
        <view class="sale-spec">{{scanItem.spec || '单一规格'}}</view>
        <view class="cart-meta">{{scanItem.shelf}} 号货架 · KW{{scanItem.code}}</view>
        <view class="scan-summary">
          <view class="scan-price">¥{{scanItem.price}} / {{scanItem.unit}}</view>
          <view class="cart-meta">购物车已有 {{scanItem.qty}} {{scanItem.unit}}</view>
        </view>
      </view>
      <view class="scan-links">
        <view aria-role="button" bindtap="undoScan">撤销本次</view>
        <view aria-role="button" bindtap="closeScan">查看购物车</view>
      </view>
      <button bindtap="scanNext">继续扫码</button>
    </view>
  </block>`;
const style=`
.product-main{width:100%;height:28vh;max-height:440rpx;margin:16rpx 0 20rpx}
.scan-sheet{box-shadow:0 -12rpx 48rpx rgba(55,39,17,.16);border-top:2rpx solid #f2e4c8}
.scan-head,.scan-summary{display:flex;align-items:center;justify-content:space-between;gap:16rpx}
.scan-head .heading{min-width:0;overflow-wrap:anywhere}
.scan-head .exit{margin:0;padding:20rpx 10rpx}
.scan-summary{margin-top:16rpx;flex-wrap:wrap}
.scan-sheet .scan-links{border-top:2rpx solid #f5e6cc;margin-top:20rpx;justify-content:space-between}
.scan-sheet .scan-links view{padding:26rpx 8rpx}
.scan-sheet button{margin:0;width:100%;flex:none}
.scan-price{font-size:42rpx;color:#a43716;font-weight:bold;margin:24rpx 0 8rpx}
.scan-strip{display:flex;align-items:center;margin:22rpx 0 14rpx;gap:24rpx}
.scan-action{display:flex;align-items:center;justify-content:center;flex:none;width:250rpx;
  min-height:104rpx;background:#ffcd28;color:#362209;border-radius:24rpx;font-weight:700;font-size:30rpx}
.scan-press{background:#efb819}
.scan-frame{position:relative;width:36rpx;height:36rpx;margin-right:16rpx;border:4rpx solid;border-radius:10rpx}
.scan-frame view{position:absolute;left:-5rpx;right:-5rpx;top:9rpx;height:4rpx;background:#362209;
  border-top:6rpx solid #ffcd28;border-bottom:6rpx solid #ffcd28}
.scan-side{flex:1;min-width:0;padding-top:12rpx}
.scan-info{color:#372711;font-weight:600;font-size:26rpx;overflow-wrap:anywhere}
.scan-links{display:flex;gap:28rpx;color:#755022;font-size:26rpx}
.scan-links view{padding:12rpx 0 16rpx}
.sale-spec{color:#563408;font-size:28rpx;font-weight:700;line-height:1.5;margin:10rpx 0;overflow-wrap:anywhere}
`;

export async function cameraDemo(){
  const files=await withSharing(await build());
  const project=JSON.parse(files.get("project.config.json"));
  assert.equal(project.appid,"touristappid");
  project.projectname="宠速星 P2 扫码模拟";
  files.set("project.config.json",JSON.stringify(project));
  const app=JSON.parse(files.get("mini/app.json"));
  app.usingComponents={...app.usingComponents,"product-cover":"/checkout_cover"};
  files.set("mini/app.json",JSON.stringify(app));
  files.set("mini/checkout_cover.json",JSON.stringify({component:true}));
  for(const ext of ["js","wxml","wxss"]){
    const file="checkout_cover."+ext;
    files.set("mini/"+file,await readFile(new URL(file,import.meta.url),"utf8"));
  }
  const inject=(file,from,to)=>{
    const key="mini/"+file,source=files.get(key);
    assert.equal(source.split(from).length,2,file);
    files.set(key,source.replace(from,()=>to));
  };
  for(const file of ["checkout_camera.js","checkout_scan.js","checkout_unit.js"])
    files.set("mini/"+file,await readFile(new URL(file,import.meta.url),"utf8"));
  // Only the synthetic catalog, never a customer or pilot identifier.
  files.set("mini/checkout_lookup.js",`module.exports=async scene=>{
    const match=/^t2_demo_0{13}([0-9]{2})$/.exec(scene);
    if(!match)return {state:"invalid"};
    const product=await getApp().source.detail("p-"+match[1].padStart(39,"0"));
    return product?{state:"ok",product}:{state:"removed"};
  };`);
  inject("source.js","petstar:shelf:demo:v1","petstar:p2:scan-demo:v1");
  inject("basket.js","return { ...item, price:",'return { ...item, saleUnit:require("./checkout_unit")(item), price:');
  inject("basket.js",'const unit = item.stripsPerBox ? "条" : "件";','const unit = require("./checkout_unit")(item);');
  inject("pages/cart.wxml","{{item.stripsPerBox?'条':'件'}}","{{item.saleUnit}}");
  inject("pages/cart.wxml","<text wx:else>{{item.icon || '🐾'}}</text>",'<product-cover wx:else sku="{{item.id}}"/>');
  inject("pages/catalog.wxml",'<view class="pic" wx:else>{{item.icon || \'🐾\'}}</view>',
    '<view class="cover" wx:else><product-cover sku="{{item.id}}"/></view>');
  inject("pages/home.wxml",'<view class="pic" wx:else>{{item.icon || \'暂无图片\'}}</view>',
    '<view class="tile-photo" wx:else><product-cover sku="{{item.id}}"/></view>');
  inject("pages/catalog.wxml",'</swiper>',
    '</swiper>\n        <view wx:else class="product-main"><product-cover sku="{{detail.id}}" large="{{true}}"/></view>');
  inject("pages/cart.wxml",'<view class="cart-meta">规格：','<view class="sale-spec">规格：');
  inject("pages/catalog.wxml",'<view class="sub" wx:if="{{detail.spec}}">{{detail.spec}}</view>',
    '<view class="sale-spec" wx:if="{{detail.spec}}">购买规格：{{detail.spec}}</view>');
  inject("pages/catalog.wxml","'到手价 ¥'+detail.price","'到手价 ¥'+detail.price+'/'+detail.saleUnit");
  inject("app.js",'require("./share").enter(this, options);',
    'require("./share").enter(this, options);\n    require("./checkout_camera").enter(this,options);');
  inject("share.js",'route === "catalog" && valid(options?.item)',
    'route === "catalog" && options?.scene===undefined && valid(options?.item)');
  inject("pages/catalog.js","if (route?.id)",
    'if (route && "scan" in route) await require("../checkout_camera").view(this,route.scan);\n    else if (route?.id)');
  // Use the exact validated SKU, not a second (potentially cached) lookup.
  inject("pages/catalog.js","async open(e) {","async open(e,verified) {");
  inject("pages/catalog.js","const quick = getApp()","const quick = !verified && getApp()");
  inject("pages/catalog.js","const p = await getApp().source.detail(id);",
    "const p = verified || await getApp().source.detail(id);");
  inject("pages/cart.js","  ...contact.methods,",`  ...contact.methods,
  ...require("../checkout_camera").cart,`);
  inject("pages/cart.js","  onHide() {","  onHide() { this.pauseScan();");
  inject("pages/cart.js","  onUnload() {",'  onUnload() { require("../checkout_camera").stop(this);');
  inject("pages/cart.js","    return this.reload();","    this.resumeScan(); return this.reload();");
  inject("pages/cart.js","      getApp().clearCart();",
    '      require("../checkout_camera").reset(this);\n      getApp().clearCart();');
  inject("pages/cart.js","      if (app.lines[id] === previous) return;",
    '      if (app.lines[id] === previous) return;\n      require("../checkout_camera").reset(this);');
  inject("pages/cart.wxml",'  <template is="guideEntry"/>',panel+'\n  <template is="guideEntry"/>');
  files.set("mini/app.wxss",files.get("mini/app.wxss")+style);
  for(const [name,data] of files)if(name.endsWith(".js"))new Function(data);
  assert([...files.values()].reduce((n,v)=>n+Buffer.byteLength(v),0)<2*1024*1024);
  return files;
}

if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const [name]=process.argv.slice(2);
  assert(process.argv.length===3&&/^demo\d{2,6}$/.test(name));
  const files=await cameraDemo();
  const dir=new URL("../../outputs/checkout_p2_"+name+"/",import.meta.url);
  await mkdir(dir);
  for(const [path,content] of files){
    const target=new URL(path,dir);
    await mkdir(new URL(".",target),{recursive:true});
    await writeFile(target,content,{flag:"wx"});
    assert((await readFile(target)).equals(Buffer.from(content)));
  }
  console.log(files.size,"个游客工程文件已校验，未上传");
}
