import test from "node:test";
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {dynamicHome} from "./checkout_p3_phone.mjs";
import {demo} from "./checkout_banners_phone.mjs";
import {defaults} from "./checkout_banners.mjs";
const slides=defaults().map(({key,target})=>({key,target,from:0,until:null,custom:key==="gift"})).reverse();

test("P3 非店主拒绝；仅返回轮播展示内容；异常时不泄露私有路径",async()=>{
  const source=await readFile(new URL("checkout_p3_live.cjs",import.meta.url),"utf8");
  const module={};
  let owner=false,reads=0;
  const policy={bucket:"cloud://dummy",folder:"trial/login/",start:Date.now()};
  const cloud={
    async downloadFile({fileID}){
      reads++;
      assert.equal(fileID,"cloud://dummy/trial/home/active.json");
      return {fileContent:JSON.stringify({batch:"a".repeat(32),items:slides})};
    },
    async getTempFileURL({fileList}){
      return {fileList:fileList.map(fileID=>({fileID,tempFileURL:"https://example.org/gift.jpg"}))};
    }
  };
  const modules={"./policy.json":policy,"wx-server-sdk":cloud,"./login.cjs":{main:async()=>owner?{owner}:{denied:true}}};
  new Function("require","exports",source)(key=>modules[key],module);
  const request=()=>module.main({action:"banners",owner:true},{});
  assert((await request()).denied);
  assert.equal(reads,0);
  owner=true;
  const response=await request();
  assert.equal(response.slides[3].src,"https://example.org/gift.jpg");
  assert(!JSON.stringify(response).includes("cloud://"));
  policy.start=0;
  assert((await request()).denied);
  cloud.downloadFile=async()=>{throw Error("private");};
  assert.deepEqual(await request(),{unavailable:true});
});

test("手机回到首页刷新顺序，旧响应不覆盖；保留原到店礼，断网回退",async()=>{
  const files=dynamicHome(await demo(defaults()));
  const js=files.get("mini/pages/home.js");
  let page;
  const requests=[];
  const app={syncPage(p){p.setData({nav:{name:"宠速星"}});},source:{},searchTags(){return ["猫粮"];}};
  const modules={"../contact":{store:{},available:true},"../share":{register:(route,p)=>page=p},
    "../desk":()=>new Promise(resolve=>requests.push(resolve))};
  new Function("require","getApp","wx",js)(k=>modules[k]||{},()=>app,{showToast(){}});
  page.setData=function(v){Object.assign(this.data,v);};
  const settle=()=>new Promise(r=>setImmediate(r));
  page.onShow();
  assert.equal(page.data.nav?.name,"宠速星");
  assert.deepEqual(page.data.words,["猫粮"]);
  for(const row of slides)assert(files.get("mini/pages/home.wxml").includes('src="/banners/'+row.key+'.jpg"'));
  page.onHide();
  page.onShow();
  requests[1]({slides:slides.map(r=>({...r,src:"/banners/"+r.key+".jpg"}))});
  await settle();
  assert.equal(page.data.slides[0].key,"care");
  requests[0]({denied:true});
  await settle();
  assert.equal(page.data.slides[0].key,"care");
  page.onShow();
  requests[2]({unavailable:true});
  await settle();
  assert.equal(page.data.slides[0].key,"gift");
  assert(files.get("mini/pages/home.wxml").includes('bindtap="copyGiftWechat"'));
});
