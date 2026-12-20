import assert from "node:assert/strict";
import {mkdir,mkdtemp,writeFile} from "node:fs/promises";
import {dirname,join} from "node:path";
import {pathToFileURL,fileURLToPath} from "node:url";
import {cameraDemo} from "./checkout_camera.mjs";
import {couponStore} from "./checkout_coupon_store.mjs";
import {withCoupons} from "./checkout_coupon_phone.mjs";
import {bannerStore,localFolder} from "./checkout_banner_store.mjs";
import {validate,defaults,targets,searches} from "./checkout_banners.mjs";

// Compile only known fields. Pictures stay out of setData and JS strings.
export function withBanners(original,items) {
  const files=new Map(original);
  const rows=validate(items)?defaults():items;
  const slides=rows.map(({key,target,keyword,start,end,image})=>{
    const src="/banners/"+key+".jpg";
    if(image)files.set("mini"+src,Buffer.from(image.slice(23),"base64"));
    return {key,target,keyword:keyword||"",src,name:targets[target],
      from:start?Date.parse(start+":00+08:00"):0,
      until:end?Date.parse(end+":00+08:00"):null};
  });
  const page="mini/pages/home";
  const markup=files.get(page+".wxml");
  const first=markup.indexOf('<swiper-item wx:if="{{hasContact}}"');
  const last=markup.indexOf("</swiper>",first);
  assert(first>=0 && last>first);
  const gift=markup.slice(first,markup.indexOf("</swiper-item>",first)+14);
  assert(gift.includes('bindtap="showVisitGift"') && gift.includes("gift-copy"));
  const body=`<block wx:for="{{slides}}" wx:key="key">
    ${gift.replace('{{hasContact}}',"{{item.key==='gift' && hasContact}}")}
    <swiper-item wx:elif="{{item.key!=='gift'}}" data-target="{{item.target}}" data-key="{{item.key}}" bindtap="campaign" aria-label="{{item.name}}">
      <image wx:if="{{item.key==='snack'}}" src="/banners/snack.jpg" mode="aspectFill"/>
      <image wx:elif="{{item.key==='food'}}" src="/banners/food.jpg" mode="aspectFill"/>
      <image wx:else src="/banners/care.jpg" mode="aspectFill"/>
    </swiper-item>
  </block>
  `;
  files.set(page+".wxml",markup.slice(0,first)+body+markup.slice(last));
  let js=files.get(page+".js");
  function replace(needle,value) {
    assert.equal(js.split(needle).length,2,needle);
    js=js.replace(needle,()=>value);
  }
  replace("  onShow() {",`  updateSlides() {
    clearTimeout(this.nextBanner);
    const now=Date.now();
    const shown=slides.filter(s=>s.from<=now && (s.until===null || now<s.until));
    this.setData({slides:shown});
    const next=Math.min(...slides.map(s=>s.from>now?s.from:s.until>now?s.until:Infinity));
    if(Number.isFinite(next))this.nextBanner=setTimeout(()=>this.updateSlides(),Math.min(next-now,86400000));
  },
  onHide() { clearTimeout(this.nextBanner); },
  onUnload() { clearTimeout(this.nextBanner); },
  onShow() {
    this.updateSlides();`);
  const campaign=js.slice(js.indexOf("  campaign(e) {"),js.indexOf("  keyword(e) {"));
  assert(campaign.includes("wx.showActionSheet"));
  replace(campaign,`  campaign(e) {
    const target=e.currentTarget.dataset.target;
    if(target==="gift")return this.showVisitGift();
    const slide=this.data.slides.find(row=>row.key===e.currentTarget.dataset.key && row.target===target);
    const q=slide?.keyword||${JSON.stringify(searches)}[target];
    if(typeof q==="string")getApp().browse({q});
  },
`);
  files.set(page+".js","const slides="+JSON.stringify(slides)+";\n"+js);
  return files;
}

export async function demo(items,offers=[]) {
  const files=await withCoupons(withBanners(await cameraDemo(),items),offers);
  const project=JSON.parse(files.get("project.config.json"));
  assert(project.appid==="touristappid" && !files.has("mini/owner.png"));
  project.projectname="宠速星 P3 离线轮播模拟";
  files.set("project.config.json",JSON.stringify(project));
  // Show the same affordances in developer tools without dialing or copying fake numbers.
  files.set("mini/contact.js",files.get("mini/contact.js")+`
const mockContact=()=>wx.showToast({title:"模拟版不使用真实联系方式",icon:"none"});
Object.assign(module.exports,{available:true,dial:mockContact,copyWechat:mockContact});
Object.assign(methods,{dial:mockContact,copyWechat:mockContact,openContact:mockContact});
`);
  for(const [name,value] of files)if(name.endsWith(".js"))new Function(value);
  assert([...files.values()].reduce((n,v)=>n+Buffer.byteLength(v),0)<2*1024*1024,
    "模拟包超过 2 MB，请缩小图片后重试");
  return files;
}

if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url){
  const saved=bannerStore(localFolder).read();
  const offers=couponStore().read();
  if(offers.recovered!==undefined)throw Error("请先核对优惠券历史版本");
  const files=await demo(saved.items,offers.items);
  const outputs=fileURLToPath(new URL("../../outputs/",import.meta.url));
  await mkdir(outputs,{recursive:true});
  const dir=await mkdtemp(join(outputs,"checkout_p3_demo_"));
  for(const [key,data] of files){
    const file=join(dir,key);
    await mkdir(dirname(file),{recursive:true});
    await writeFile(file,data,{flag:"wx"});
  }
  console.log("微信开发者工具离线工程（模拟商品，不可上传）",dir,"轮播版本",saved.recovered??saved.version);
}
