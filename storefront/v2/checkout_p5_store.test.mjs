import test from "node:test";
import assert from "node:assert/strict";
import {posix} from "node:path";
import {storePhone} from "./checkout_p5_store.mjs";
import {storeShelfEntry,storeOrderEntry,storePrivate,storePayment} from "./checkout_p5_store_access.mjs";
import {createHash} from "node:crypto";
import {changedFiles} from "./checkout_p5_store_guard.mjs";
import storeClient from "./checkout_p5_store_entry.cjs";
import {readFile} from "node:fs/promises";
import originalCaller from "./shelf_caller.cjs";

test("交付比对覆盖页面、样式、二进制图片和增删文件",()=>{
  const original=new Map([["cart.wxml","店主帮选"],["contact.wxss","original"],["icon.png",Buffer.from([0,1])]]);
  const copy=new Map(original);
  copy.set("cart.wxml",Buffer.from("店主帮选"));
  assert.deepEqual(changedFiles(original,copy),[]);
  copy.delete("cart.wxml");
  copy.set("contact.wxss","new");
  copy.set("icon.png",Buffer.from([0,2]));
  copy.set("extra.js","added");
  assert.deepEqual(changedFiles(original,copy),["cart.wxml","contact.wxss","extra.js","icon.png"]);
});

test("catalog integrity is independent of individual shelf codes",()=>{
  const raw=JSON.stringify({rows:[{code:"5053",name:"提摩西草"},{code:"5053",name:"衣服"}]});
  const policy={revision:createHash("sha256").update(raw).digest("hex"),updatedAt:Date.now(),maxAge:60000};
  assert.throws(()=>storePayment({policy},{raw:raw+" "}),/版本/);
});
const appid="wx"+"1".repeat(16),env="shop-offline";
function binding(policy,user){
  const identityBatch="d".repeat(32);
  const hash=s=>createHash("sha256").update(s).digest("hex");
  return {appid,env,identityBatch,owner:policy.shopOwner,guest:hash(identityBatch+hash([appid,env,user].join(":")))};
}

test("独立商品与心愿包：真实调用上下文双人准入，拒绝第三人和上下文不符",async()=>{
  const hash=s=>createHash("sha256").update(s).digest("hex");
  const pair=binding({shopOwner:hash([appid,env,"owner"].join(":"))},"customer");
  const code=await readFile(new URL("checkout_p5_store_pair.cjs",import.meta.url),"utf8");
  const mod={};
  new Function("exports","require",code)(mod,k=>({"node:crypto":{createHash},
    "./original_caller.cjs":originalCaller,"./pair.json":pair})[k]);
  const call=(user,who=user,space=env)=>mod.caller({env,appid,access:"customers"},
    {getWXContext:()=>({ENV:space,APPID:appid,OPENID:user})},{environment:{WX_OPENID:who,WX_APPID:appid}});
  assert.equal(call("owner"),pair.owner);
  assert.equal(call("customer"),hash([appid,env,"customer"].join(":")));
  assert.equal(call("other"),null);
  assert.equal(call("customer","owner"),null);
  assert.equal(call("owner","owner","other"),null);
  assert.equal(call(""),null);
});

test("local store phone: cloud shelf, original contacts, closed module graph",async()=>{
  const f=await storePhone({appid,env},{phone:"13800000000",wechat:"test-shop",cardImage:Buffer.from("test")});
  assert.ok(f.has("mini/owner.png"));
  assert.match(f.get("mini/contact.wxml"),/quick wx-icon/);
  assert.match(f.get("mini/contact.js"),/contactOpen: true/);
  assert.match(f.get("mini/pages/cart.wxml"),/bindtap="helpPick"/);
  assert.match(f.get("mini/pages/workbench.wxml"),/代客选货/);
  assert.match(f.get("mini/pages/home.wxml"),/copyGiftWechat/);
  assert.match(f.get("mini/pages/wish.wxml"),/<textarea/);
  assert.match(f.get("mini/shop_privacy.wxss"),/^\.shop-privacy-link\{/);
  const cart=f.get("mini/pages/cart.wxml");
  assert.ok(cart.indexOf("<shop-privacy")>cart.indexOf('class="scan-strip"'));
  const contact={exports:{}},events=[];
  const wx={makePhoneCall:()=>events.push("dial"),setClipboardData:()=>events.push("copy")};
  new Function("module","require","wx","getApp",f.get("mini/contact.js"))(contact,
    ()=>({phone:"test",wechat:"shop",card:"/owner.png"}),wx,()=>({overlay:()=>{}}));
  const page={setData:d=>Object.assign(page,d),...contact.exports.methods};
  page.openContact();
  assert.equal(page.contactOpen,true);
  assert.deepEqual(events,[]);
  page.copyWechat();
  page.dial();
  assert.deepEqual(events,["copy","dial"]);
  assert.match(f.get("mini/cart_service.js"),/checkoutStoreOrder/);
  assert.match(f.get("mini/source.js"),/"shelfCustomerStore"/);
  assert.match(f.get("mini/source.js"),/"shelfWishStore"/);
  assert.doesNotMatch(f.get("mini/source.js"),/"shelf(Customer|Wish)"/);
  for(const [k,v] of f){
    if(k.endsWith(".js")){
      new Function(v);
      for(const [,x] of v.matchAll(/require\(["'](.*?)["']\)/g)){
        assert.ok(f.has(posix.join(posix.dirname(k),x.endsWith(".js")?x:x+".js")),k+" "+x);
      }
    }
    if(k.endsWith(".wxml")){
      const tags=[];
      for(const [,end,t,rest] of String(v).matchAll(/<(\/?)([\w-]+)([^>]*?)>/g)){
        if(end)assert.equal(tags.pop(),t,k);
        else if(!rest.endsWith("/"))tags.push(t);
      }
      assert.deepEqual(tags,[],k);
    }
    if(/\.(js|wxml|json)$/.test(k))assert.doesNotMatch(String(v),/模拟|验收|checkoutP\d|试领/);
  }
  await assert.rejects(storePhone({appid,env},""));
});

test("verified customer only, no owner substitution or grant replay",async()=>{
  const docs=new Map();
  const cloud={getWXContext:()=>({ENV:env,APPID:appid,OPENID:"buyer"}),
    database:()=>({runTransaction:fn=>fn({collection:()=>({doc:k=>({
      get:()=>({data:docs.get(k)??null}),set:({data})=>docs.set(k,data)
    })})})})};
  const policy={appid,env,mchid:"1111111111",access:"customers",shopOwner:"a".repeat(64),
    collection:"checkout_p5_cart_store01",revision:"b".repeat(64)};
  const host={policy,cloud,pair:binding(policy,"buyer"),resolveScene:()=>"p-"+"1".repeat(39)};
  let packet;
  const service=storePrivate(host,fixed=>({delegated:({owner})=>({manager:owner===fixed.policy.shopOwner})}));
  const entry=storeOrderEntry({...host,forward:async p=>{
    packet=p;
    assert.deepEqual(await service({...p,owner:policy.shopOwner}),{denied:true});
    return {requestId:"ok",result:await service(p)};
  }});
  const context={environment:{WX_APPID:appid,WX_OPENID:"buyer"}};
  const event={action:"myOrders",offset:0};
  for(const pair of [undefined,binding(policy,"stranger"),{...host.pair,env:"different"}]){
    assert.deepEqual(await storeOrderEntry({...host,pair})(event,context),{denied:true});
    assert.equal(docs.size,0);
  }
  assert.deepEqual(await entry(event,{}),{denied:true});
  assert.deepEqual(await entry({...event,owner:policy.shopOwner},context),{denied:true});
  assert.deepEqual(await entry(event,context),{manager:false});
  assert.deepEqual(await service(packet),{denied:true});
  assert.deepEqual(await entry({action:"lookup",scene:"t2_"+"x".repeat(20)},context),{id:"p-"+"1".repeat(39)});
  assert.throws(()=>storePrivate({...host,policy:{...policy,collection:"checkout_p5_cart_centmall01"}},()=>({})));
});

test("店主选货、顾客领码、到期及撤销：不接受顾客传价或冒用身份",async()=>{
  const id="p-"+"1".repeat(39);
  const hash=s=>createHash("sha256").update(s).digest("hex");
  const raw=JSON.stringify({version:1,date:"2026-12-23",tree:[["猫粮",[]]],rows:[
    {id,name:"商品",category:"猫粮",paths:["猫粮"],spec:"1袋",code:"1001",shelf:1,
     originalPrice:15,discountPrice:10,quantity:5,rank:1,group:null,single:true,brand:"测试",
     thumb:hash("thumb"),gallery:[hash("photo")]}]});
  let time=1800000000000,doc=null;
  const policy={appid,env,mchid:"1111111111",access:"customers",shopOwner:hash([appid,env,"owner"].join(":")),
    collection:"checkout_p5_cart_store01",revision:hash(raw),updatedAt:time,maxAge:7200000};
  const scene="t2_"+"x".repeat(20);
  const bindClient=async (user,config=policy)=>{
    const cloud={getWXContext:()=>({ENV:env,APPID:appid,OPENID:user})};
    const invoke=await storeClient.bind({cloud,policy:config,pair:binding(policy,"customer"),
      shelf:{raw,revision:policy.revision,labels:[{id,scene}]}});
    return event=>invoke(event,{environment:{WX_APPID:appid,WX_OPENID:user}});
  };
  const allowed=await bindClient("customer"),rejected=await bindClient("other");
  assert.deepEqual(await allowed({action:"lookup",scene}),{id});
  assert.deepEqual(await allowed({action:"lookup",scene,owner:policy.shopOwner}),{denied:true});
  assert.deepEqual(await rejected({action:"lookup",scene}),{denied:true});
  assert.deepEqual(await rejected({action:"assist",op:"access",fields:{}}),{denied:true});
  const retail={...policy,edition:"retail01",audience:"pair"};
  const restricted=await bindClient("other",retail);
  assert.deepEqual(await restricted({action:"lookup",scene,audience:"customers"}),{denied:true});
  const reviewer=await bindClient("other",{...retail,audience:"customers"});
  assert.deepEqual(await reviewer({action:"lookup",scene}),{id});
  assert.deepEqual(await reviewer({action:"assist",op:"access",fields:{}}),{denied:true});
  assert.deepEqual(await allowed({_action:"cart_notice"}),{denied:true});
  function as(user){
    const cloud={getWXContext:()=>({ENV:env,APPID:appid,OPENID:user}),
      database:()=>({runTransaction:fn=>fn({collection:()=>({doc:()=>({
        get:()=>({data:structuredClone(doc)}),set:({data})=>{doc=structuredClone(data);}
      })})})})};
    const entry=storeShelfEntry({policy,cloud,pair:binding(policy,"customer"),now:()=>time},{raw,revision:policy.revision,labels:[{id,scene}]});
    return (op,fields={})=>entry(op==="lookup"?{action:"lookup",scene}:{action:"assist",op,fields},
      {environment:{WX_APPID:appid,WX_OPENID:user}});
  }
  const shop=as("owner"),customer=as("customer"),other=as("other");
  assert.deepEqual(await customer("lookup"),{id});
  assert.deepEqual(await other("lookup"),{denied:true});
  assert.equal((await customer("access")).denied,true);
  assert.equal((await shop("access")).products[0].id,id);
  const data={lines:[{id,qty:2,price:1}],request:"abcdef"};
  assert.equal((await customer("invite",data)).denied,true);
  const {code}=await shop("invite",data);
  assert.match(code,/^\d{6}$/);
  assert.equal((await shop("invite",data)).code,code);
  assert.deepEqual(await other("inspect",{code}),{denied:true});
  assert.deepEqual(await customer("inspect",{code}),{count:2});
  assert.equal((await customer("load",{code})).lines[0].price,1000);
  assert.deepEqual(await other("load",{code}),{denied:true});
  assert.equal((await shop("history")).links[0].claimed,true);
  const second=await shop("invite",{...data,request:"abcdefg"});
  const {link}=(await shop("history")).links[0];
  assert.ok((await shop("withdraw",{link})).closed);
  assert.ok((await customer("load",second)).error);
  const third=await shop("invite",{...data,request:"abcdefgh"});
  time+=1800000;
  assert.ok((await customer("load",third)).error);
});
