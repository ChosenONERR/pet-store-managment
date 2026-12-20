// Standalone, local-only tourist projects. No identifiers or data from a WeChat account.
import assert from "node:assert/strict";
import {readFile,writeFile,mkdir} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {build} from "./shelf_build.mjs";
import {withSharing} from "./shelf_share.mjs";
import {ownerDesk} from "./checkout_owner.mjs";

export async function withWorkbench(original, adapter) {
  const files = new Map(original);
  const app = JSON.parse(files.get("mini/app.json"));
  assert.equal(app.tabBar.list.length,5);
  app.pages.push("pages/workbench");
  files.set("mini/app.json",JSON.stringify(app));
  files.set("mini/desk.js",adapter);
  for (const ext of ["wxml","wxss","js"]) {
    const asset = new URL("./checkout_workbench."+ext,import.meta.url);
    files.set("mini/pages/workbench."+ext,await readFile(asset,"utf8"));
  }
  files.set("mini/pages/workbench.json",JSON.stringify({
    navigationStyle:"default",navigationBarTitleText:"店主工作台",
    enableShareAppMessage:false,enableShareTimeline:false
  }));
  function inject(file,from,to) {
    const source=files.get(file);
    assert.equal(source.split(from).length,2,file);
    files.set(file,source.replace(from,()=>to));
  }
  inject("mini/pages/cart.wxml",'    <view wx:if="{{units}}" class="clear-cart"',
    '    <view wx:if="{{deskAccess}}" class="desk-entry" aria-role="button" bindtap="openDesk">店主工作台 ›</view>\n    <view wx:if="{{units}}" class="clear-cart"');
  files.set("mini/app.wxss",files.get("mini/app.wxss")+
    "\n.desk-entry{order:2;font-size:25rpx;font-weight:bold;background:#ffcd28;border-radius:30rpx;padding:16rpx 20rpx}\n");
  inject("mini/pages/cart.js","  onShow() {",`  openDesk() {
    if (this.data.deskAccess && !getApp().singlePage) wx.navigateTo({url:"/pages/workbench"});
  },
  onShow() {
    this.setData({deskAccess:false});
    const visit = this.visit = {};
    Promise.resolve().then(()=>require("../desk")("access")).then(result=>{
      if (this.visit===visit && result?.owner===true) this.setData({deskAccess:true});
    }).catch(()=>{});`);
  inject("mini/pages/cart.js","  onHide() {","  onHide() { this.visit=null; this.setData({deskAccess:false});");
  for (const [file,data] of files) if (file.endsWith(".js")) new Function(data);
  return files;
}

export async function demoPhone(role) {
  assert(["owner","customer"].includes(role));
  const mini=await withSharing(await build());
  const config=JSON.parse(mini.get("project.config.json"));
  assert.equal(config.appid,"touristappid");
  config.projectname="宠速星 P1 "+(role==="owner"?"模拟店主":"模拟顾客");
  mini.set("project.config.json",JSON.stringify(config));
  mini.set("mini/source.js",mini.get("mini/source.js").replace("shelf:demo","p1:"+role));
  // Resolve synthetic authorization at build time. No option, storage value or route grants access.
  const call=ownerDesk("owner");
  const responses={access:call(role,{action:"access"}),overview:call(role,{action:"overview"})};
  const adapter="const replies="+JSON.stringify(responses)+";\n"+
    "module.exports=async action=>action==='access'||action==='overview'?replies[action]:{denied:true};";
  return withWorkbench(mini,adapter);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const name=process.argv[2];
  assert(process.argv.length===3 && /^[a-z0-9]{6,16}$/.test(name),"请指定新的本机批次名");
  const out=new URL("../../outputs/checkout_p1_"+name+"/",import.meta.url);
  await mkdir(out);
  for (const role of ["owner","customer"]) {
    const files=await demoPhone(role);
    for (const [path,data] of files) {
      assert(path==="project.config.json" || path.startsWith("mini/"));
      const dest=new URL(role+"/"+path,out);
      await mkdir(new URL(".",dest),{recursive:true});
      await writeFile(dest,data,{flag:"wx"});
      assert((await readFile(dest)).equals(Buffer.from(data)));
    }
    console.log(role,files.size,"个文件已回读，游客模拟包，未上传");
  }
}
