import test from "node:test";
import assert from "node:assert/strict";
import {rehearsal} from "./checkout_p4.js";
import {cents,quote} from "./checkout_coupons.mjs";
import {orderDemo} from "./checkout_p4_phone.mjs";

function demo(){
  let time=100000;
  const item={id:"cat",name:"猫粮",code:"9002",spec:"1.5kg",originalPrice:60,discountPrice:49,inStock:true,quantity:10};
  const batch={revision:"one",at:time,find:id=>id===item.id?item:null};
  const tickets=[{user:"a",at:time}];
  const offer={id:1,type:"minus",min:8000,value:1000,stack:true,useStart:time,useEnd:time+3600000,tickets};
  const api=rehearsal({owner:"shop",catalog:()=>batch,wallet:()=>[offer],quote,cents,now:()=>time});
  const who=actor=>(action,args={})=>api.handle(actor,{action,...args});
  const lines=[{id:"cat",qty:2,price:1}];
  return {shop:who("shop"),a:who("a"),b:who("b"),item,batch,offer,lines,api,tick:n=>time+=n};
}

test("代选先配对，未匹配的人无法抢占、查看、代付、撤销或使用他人的券",()=>{
  const {shop,a,b,lines}=demo();
  assert.throws(()=>a("invite",{lines,owner:"shop"}));
  const invite=shop("invite",{lines});
  const other=b("request",invite);
  const req=a("request",invite);
  assert.notEqual(other.phrase,req.phrase);
  assert.deepEqual(a("request",invite),req);
  assert.deepEqual(Object.keys(req),["phrase","until"]);
  assert.throws(()=>b("confirm",{...invite,...other}));
  assert.throws(()=>a("preview",invite));
  assert.throws(()=>shop("confirm",{...invite,phrase:"wrong"}));
  shop("confirm",{...invite,...req});
  assert.throws(()=>shop("confirm",{...invite,...other}));
  assert.throws(()=>b("preview",{...invite,lines,buyer:"a"}));
  const p=a("preview",{...invite,lines:[],total:1});
  const another=a("preview",invite);
  assert.equal(p.bill.due,8800);
  p.bill.due=1;
  assert.throws(()=>b("submit",p));
  const order=a("submit",p);
  assert.equal(order.bill.due,8800);
  assert.equal(order.assisted,true);
  assert.throws(()=>a("submit",another));
  assert.deepEqual(b("history"),{links:[],orders:[]});
  for(const action of ["cancel","simulate"])assert.throws(()=>b(action,order));
  assert.throws(()=>shop("simulate",order));
  shop("withdraw",invite);
  assert.equal(a("simulate",order).status,"cancelled");
  assert.equal(a("preview",{lines}).bill.due,8800);
});

test("同一预览重试只建一单；并发持券必须重看，模拟付后不重复释放",()=>{
  const {a,b,lines,api,shop}=demo();
  const p=a("preview",{lines}),q=a("preview",{lines});
  assert.equal(b("preview",{lines,user:"a"}).bill.due,9800);
  const order=a("submit",p);
  assert.deepEqual(a("submit",p),order);
  assert.throws(()=>a("submit",q),/重新核对/);
  assert.equal(api.held("a",1),1);
  assert.equal(a("preview",{lines}).bill.due,9800);
  const paid=a("simulate",order);
  assert.equal(paid.status,"paid");
  assert.deepEqual(a("simulate",order),paid);
  assert.deepEqual(shop("cancel",order),paid);
  assert.equal(api.held("a",1),1);
  assert.equal(a("history").orders.length,1);
});

test("超时、撤回和取消释放锁定，变价、过期券或换品不按旧价完成",()=>{
  const {shop,a,lines,tick,item,api,offer,batch}=demo();
  const invite=shop("invite",{lines});
  const make=()=>a("submit",a("preview",{lines}));
  const order=make();
  tick(900000);
  assert.throws(()=>a("request",invite));
  assert.equal(a("simulate",order).status,"expired");
  assert.equal(api.held("a",1),0);
  assert.equal(a("cancel",make()).status,"cancelled");
  const before=a("preview",{lines});
  item.discountPrice=50;
  assert.throws(()=>a("submit",before),/重新核对/);
  const pending=make();
  item.spec="500g";
  assert.equal(a("simulate",pending).status,"changed");
  assert.equal(a("history").orders[0].bill.lines[0].spec,"1.5kg");
  const changed=make();
  batch.revision="two";
  assert.equal(a("simulate",changed).status,"changed");
  const last=make();
  offer.useEnd=1;
  assert.equal(a("simulate",last).status,"changed");
  assert.equal(api.held("a",1),0);
});

test("按规格核价，拒绝数量异常、重复行、缺货、无价与过期批次",()=>{
  const {a,lines,item,tick}=demo();
  for(const qty of [-1,0,1.2,"2",11])assert.throws(()=>a("preview",{lines:[{id:"cat",qty}]}));
  assert.throws(()=>a("preview",{lines:[...lines,...lines]}));
  item.minimum=3;
  assert.throws(()=>a("preview",{lines}));
  item.minimum=1;
  item.inStock=false;
  assert.throws(()=>a("preview",{lines}));
  item.inStock=true;
  item.discountPrice=0;
  assert.throws(()=>a("preview",{lines}));
  item.discountPrice=49;
  tick(30*3600000);
  assert.throws(()=>a("preview",{lines}),/更新/);
});

test("仅游客包：按货号代选、配对、顾客用券、取消返还、购物车自选及工作台查单",async()=>{
  const files=await orderDemo();
  assert.equal(JSON.parse(files.get("project.config.json")).appid,"touristappid");
  assert.equal(JSON.parse(files.get("mini/app.json")).tabBar.list.length,5);
  assert(!files.has("mini/owner.png"));
  for(const [file,body] of files)if(file.endsWith(".js"))assert(!/wx\.(requestPayment|cloud\.)/.test(body),file);
  const storage=new Map(),modules={};
  const wx={getStorageSync:k=>storage.get(k),setStorageSync:(k,v)=>storage.set(k,v),
    showModal:options=>options.success?.({confirm:true})};
  const load=k=>modules[k.replace(/^\.\.?\//,"")];
  for(const name of ["sample","checkout_unit","checkout_p4","demo_wallet","basket","desk"]){
    const mod={};
    new Function("module","require","wx",files.get("mini/"+name+".js"))(mod,load,wx);
    modules[name]=mod.exports;
  }
  const cat=modules.sample.list({q:"9002"}).items[0];
  const app={lines:{[cat.id]:2},unchecked:new Set()};
  function page(mode,file="orders"){
    let p;
    new Function("require","wx","getApp","Page",files.get("mini/pages/"+file+".js"))(load,wx,()=>app,obj=>p=obj);
    p.setData=patch=>Object.assign(p.data,patch);
    p.onLoad?.({mode});
    return p;
  }
  const event=dataset=>({currentTarget:{dataset}});
  assert.equal(modules.demo_wallet.take(1),"已模拟领取");
  const seller=page("pick");
  seller.search({detail:{value:"9002"}});
  assert.equal(seller.data.choices.length,1);
  for(let i=0;i<2;i++)seller.change(event({id:cat.id,by:1}));
  seller.invite();
  const {link}=seller.data.links[0];
  seller.request(event({link}));
  seller.confirm(event({link,phrase:seller.data.links[0].phrases[0]}));
  const customer=page();
  customer.refresh();
  customer.review(event({link}));
  assert.equal(customer.data.review.receipt.due,"¥88.00");
  customer.submit();
  const cart=()=>modules.basket.cart(app.lines).total;
  assert.equal(cart(),"98.00");
  customer.decide(event({id:customer.data.orders[0].id,action:"cancel"}));
  assert.equal(cart(),"88.00");
  const self=page("cart");
  self.submit();
  self.decide(event({id:self.data.orders[0].id,action:"simulate"}));
  assert.equal(self.data.orders[0].status,"模拟已付");
  const work=page("","workbench");
  await work.onShow();
  assert.equal(work.data.total,"88.00");
  assert.equal(work.data.orders.length,2);
  assert.equal(app.lines[cat.id],2);
});

test("同一无券自选清单开两页不会重复下单",()=>{
  const {b,lines}=demo();
  const first=b("preview",{lines}),second=b("preview",{lines});
  b("submit",first);
  assert.throws(()=>b("submit",second),/已有待付/);
});
