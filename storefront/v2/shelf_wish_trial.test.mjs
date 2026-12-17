import test from "node:test";
import assert from "node:assert/strict";
import { sha } from "./cloud_catalog.mjs";
import { phone } from "./shelf_wish_phone.mjs";
import trial from "./shelf_wish_trial.cjs";
import { downloadTarget, verifyRow } from "./shelf_wish_receive.mjs";

test("CloudBase signed storage: accept only expected path and host",()=>{
  const key="shelfWishTrial/batch/entry.json";
  const url="https://sh1.storage.tcloudbase.com/"+key+"?test=1";
  assert.equal(downloadTarget(url,key).pathname,"/"+key);
  for(const invalid of [url.replace("https:","http:"),url.replace(".com/",".com.other/"),
      url.replace("sh1.","a.b."),url.replace("sh1.","user@sh1."),url.replace("batch","other"),
      url.split("?")[0],url.replace(".com/",".com:3000/")])
    assert.throws(()=>downloadTarget(invalid,key));
});
const appid="wx"+"e".repeat(16), env="xingban-pet-"+"e".repeat(17);
const cfg={appid,env,member:sha([appid,env,"owner"].join(":")),batch:"a".repeat(32),start:1,end:50,bucket:"cloud://test"};
const ctx={environment:{WX_APPID:appid,WX_OPENID:"owner"}};
const id="wish-"+"b".repeat(32);
const event={id,batch:cfg.batch,text:"希望补货无香猫砂"};
test("slow submit unlocks at six seconds, late ack clears only its own draft",async()=>{
  const files=await phone(cfg);
  let page,finish,expire,modal,calls=0,opened=false;
  const source={submitWish:req=>new Promise(resolve=>{
    calls++;
    finish=()=>resolve({id:req.id,queued:true,saved:false,notified:false});
  })};
  const wx={showModal:options=>{modal=options;}};
  const mockRequire=path=>path.includes("contact")
    ? {methods:{openContact(){opened=true}},available:true}
    : {normalizeWish:text=>text.trim()};
  new Function("Page","wx","getApp","require","setTimeout","clearTimeout",files.get("mini/pages/wish.js"))(
    def=>{page={...def,setData(change){Object.assign(this.data,change)}}},
    wx,()=>({source}),mockRequire,(cb,ms)=>{assert.equal(ms,6000);expire=cb},()=>{});
  page.edit({detail:{value:"想买无香猫砂"}});
  const submitted=page.save();
  assert.equal(page.data.sending,true);
  expire();
  await submitted;
  assert.equal(page.data.sending,false);
  assert.equal(modal.title,"暂未确认送达");
  assert.equal(modal.confirmText,"联系店主");
  modal.success({confirm:true});
  assert(opened);
  await page.save();
  assert.equal(calls,1);
  finish();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(modal.title,"心愿已收到");
  assert.equal(page.data.wish,"");
  page.edit({detail:{value:"想买猫粮"}});
  const again=page.save();
  expire();
  await again;
  page.edit({detail:{value:"换成狗粮"}});
  finish();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(page.data.wish,"换成狗粮");
});
function mock(){
  const items=new Map();
  return {items,getWXContext:()=>({APPID:appid,ENV:env,OPENID:"owner"}),
    uploadFile:async ({cloudPath,fileContent})=>{
      items.set(cloudPath,JSON.parse(fileContent.toString()));
      return {fileID:cfg.bucket+"/"+cloudPath};
    }};
}
test("reject identity mismatch, expired, wrong batch, contact text and invalid id",async()=>{
  const cloud=mock();
  const call=(e,c=ctx,n=4)=>trial.accept(cfg,cloud,e,c,n);
  for(const p of [call(event,{}),call(event,ctx,51),call({...event,batch:"x"}),call({...event,text:"a@example.com"}),
    call({...event,id:"bad"}),call(event,{environment:{...ctx.environment,WX_OPENID:"other"}})])
    assert.deepEqual(await p,{denied:true});
  assert.equal(cloud.items.size,0);
});
test("phone via isolated event; lost ack, retry and reopened page share one entry",async()=>{
  const cloud=mock(), files=await phone(cfg);
  assert(!JSON.parse(files.get("project.config.json")).cloudfunctionRoot);
  const source=files.get("mini/source.js");
  assert(!source.includes(cfg.member));
  let lost=true;
  const open=()=>{
    const mod={exports:{}};
    const wx={cloud:{init(){},async callFunction({name,data}){
      assert.equal(name,"shelfWishTrial");
      const result=await trial.accept(cfg,cloud,data,ctx,4);
      if(lost){lost=false;return {result:{...result,notified:true}}}
      return {result};
    }}};
    new Function("module","wx",source)(mod,wx);
    return mod.exports.selectSource();
  };
  const first=open();
  await assert.rejects(first.submitWish(event));
  const ack=await first.submitWish(event);
  const receipt="wish-"+sha(cfg.batch+":"+event.text).slice(0,32);
  assert.deepEqual(ack,{id,receipt,queued:true,saved:false,notified:false});
  assert.deepEqual(await first.submitWish(event),{id,rejected:true});
  const query={id,batch:cfg.batch,action:"status",receipt};
  const check=()=>trial.accept(cfg,cloud,query,ctx,5);
  assert.deepEqual(await check(),{id,queued:true});
  let marker={batch:"other",id:receipt,status:"confirmed"};
  cloud.downloadFile=async ({fileID})=>{
    assert.equal(fileID,cfg.bucket+"/shelfWishReceipts/"+cfg.batch+"/"+receipt+".json");
    return {fileContent:Buffer.from(JSON.stringify(marker))};
  };
  assert.deepEqual(await check(),{denied:true});
  marker.batch=cfg.batch;
  marker.status="failed";
  assert.deepEqual(await check(),{id,failed:true});
  marker.status="confirmed";
  assert.deepEqual(await check(),{id,queued:false,saved:true,notified:true});
  assert.deepEqual(await trial.accept(cfg,cloud,query,{},5),{denied:true});
  assert.deepEqual(await trial.accept(cfg,cloud,query,ctx,50),{denied:true});
  await open().submitWish({...event,id:"wish-"+"c".repeat(32)});
  assert.equal(cloud.items.size,1);
  const stored=[...cloud.items.values()][0];
  assert.equal(stored.id,"wish-"+sha(cfg.batch+":"+event.text).slice(0,32));
  assert.equal(stored.text,event.text);
  const key=[...cloud.items.keys()][0];
  assert.deepEqual(verifyRow(cfg,key,stored),stored);
  assert.throws(()=>verifyRow(cfg,key,{...stored,text:"changed"}));
  assert.throws(()=>verifyRow(cfg,key,{...stored,at:51}));
  assert.throws(()=>verifyRow(cfg,"unrelated/"+key,stored));
});
