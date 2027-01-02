import test from "node:test";
import assert from "node:assert/strict";
import {generateKeyPairSync,sign,randomBytes,createCipheriv} from "node:crypto";
import {cartBackend,cartNoticeRelay} from "./checkout_p5_cart_backend.mjs";
import {reconcileCartBills} from "./checkout_p5_cart_bill.mjs";
import {orderEntry,privateEntry,timerEntry} from "./checkout_p5_cart_access.mjs";
import {cartBundle} from "./checkout_p5_cart_bundle.mjs";
import {wxEntry} from "./checkout_p5_cart_wx.mjs";
import {readFile} from "node:fs/promises";
import {cartOrderHandler,cartOrderService} from "./checkout_p5_cart_order.mjs";
import {bindStore} from "./checkout_p5_retail_entry.mjs";
import {paymentHost,triggerName} from "./checkout_p5_retail.mjs";
import {launchParams} from "./checkout_p5_wechat.mjs";
import cartCheckout from "./checkout_p5_cart.js";
import {cashier} from "./checkout_p5_cashier.cjs";
import {sha} from "./cloud_catalog.mjs";

const appid="wx"+"1".repeat(16),env="offline-cart",mchid="1234567890";
const at=1800000000000;
const sku=n=>"p-"+String(n).padStart(39,"0");
const owner=user=>sha([appid,env,user].join(":"));
const hash=parts=>sha(JSON.stringify(parts)).slice(0,32);
const scope=hash([appid,mchid,env,owner("shopper")]);
const collection="checkout_p5_cart_local01";
const preview=(n=1,qty=2)=>({action:"preview",lines:[{id:sku(n),qty}]});
const submit=key=>({action:"submit",key});
const resolve=key=>({action:"resolve",key});

function fixture(oneCent=false,collectionName=collection){
  const rows=[1,2].map(n=>({id:sku(n),name:"合成猫粮"+n,category:"猫粮",paths:["猫粮"],
    spec:"1.5kg",code:String(9000+n),shelf:1,originalPrice:60,discountPrice:49,quantity:8,
    rank:n,group:null,single:true,brand:"样例",thumb:sha("thumb"+n),gallery:[sha("photo"+n)]}));
  const terms={type:"minus",min:oneCent?9800:8000,value:oneCent?9799:1000,cap:0,limit:1,per:1,stack:true,show:true,
    start:at,end:at+3600000,useStart:at,useEnd:at+3600000};
  const wallet={kind:"wallet",scope,key:owner("shopper"),value:[
    {owner:owner("shopper"),id:"individual-ticket",terms,status:"available"}]};
  const options={now:at,enabled:true};
  const state={docs:new Map([[hash(["wallet",scope,wallet.key]),wallet]]),retries:0};
  const docs=kind=>[...state.docs.values()].filter(d=>d.kind===kind).map(d=>d.value);
  // A conflicting commit discards the whole snapshot and reruns the callback.
  const db={
    command:{gt:min=>({and:max=>({min,max})}),lte:max=>max},
    collection(name){
      assert.equal(name,collectionName);
      return {where(filter){
        if(!filter["value.next"]){
          const rows=[...state.docs].filter(([,d])=>Object.entries(filter).every(([k,v])=>
            (k==="kind"?d.kind:d.value[k.slice(6)])===v))
            .sort(([i,a],[j,b])=>b.value.createdAt-a.value.createdAt||j.localeCompare(i));
          let start=0;
          return {orderBy(){return this;},skip(n){start=n;return this;},
            limit:n=>({get:async()=>({data:structuredClone(rows.slice(start,start+n).map(([,d])=>d))})})};
        }
        const {min,max}=filter["value.next"];
        const candidates=docs(filter.kind).filter(o=>o.next>min&&o.next<=max&&
          o.appid===filter["value.appid"]&&o.mchid===filter["value.mchid"]&&
          o.status===filter["value.status"]&&o.attempted===filter["value.attempted"]);
        return {orderBy:()=>({
          field(fields){
            assert.deepEqual(fields,{_id:true});
            return {limit:n=>({get:async()=>{
              assert.equal(n,1);
              state.probes=(state.probes||0)+1;
              if(options.probeError)throw Error("probe unavailable");
              if(options.badProbe)return options.badProbe;
              return {data:candidates.length?[{_id:"matched"}]:[]};
            }})};
          },
          limit:n=>({get:async()=>({data:candidates.sort((a,b)=>a.next-b.next)
            .slice(0,n).map(value=>({value:structuredClone(value)}))})})
        })};
      }};
    },
    async runTransaction(work){
    for(let attempt=0;attempt<5;attempt++){
      const before=state.docs,next=structuredClone(before);
      let writes=0;
      const tx={collection(name){
        assert.equal(name,collectionName);
        return {doc(key){
          assert.match(key,/^[0-9a-f]{32}$/);
          return {
            async get(){return {data:structuredClone(next.get(key)??null)};},
            async set({data}){
              next.set(key,structuredClone(data));
              if(++writes===options.failWrite)throw Error("write interrupted");
            }
          };
        }};
      }};
      const result=await work(tx);
      if(before!==state.docs){state.retries++;continue;}
      if(writes)state.docs=next;
      if(writes&&options.lost)throw Error("commit reply lost");
      return result;
    }
    throw Error("conflict");
  }};
  function open(user="shopper",overrides={}){
    const bytes=Buffer.from(JSON.stringify({version:1,date:"2026-12-15",tree:[["猫粮",[]]],rows}));
    const policy={appid,mchid,env,collection,access:"members",members:[owner("shopper"),owner("second")],
      maxAge:7200000,maxDue:20000,revision:sha(bytes),updatedAt:at,...overrides};
    const cloud={database(config){assert.equal(config.throwOnNotFound,false);return db;},
      getWXContext:()=>({ENV:env,APPID:appid,OPENID:user})};
    const config={policy,cloud,readCatalog:async()=>bytes,payment:options.payment,
      now:()=>options.now,allowOrders:()=>options.enabled,allowPickup:()=>options.pickup===true,
      shipping:options.shipping,allowRefund:()=>options.refund===true};
    const backend=options.bind?options.bind({...config,merchant:options.merchant,triggerName:"cart-only"}):
      options.merchant?cartBackend({...config,merchant:options.merchant,triggerName:"cart-only"}):
      options.payment?cartOrderService(config):{customer:cartOrderHandler(config)};
    const {customer,recover}=backend;
    const run=(event,who=user)=>customer(event,{environment:{WX_APPID:appid,WX_OPENID:who}});
    run.recover=recover;
    run.timer=backend.timer;
    run.notice=backend.notice;
    return run;
  }
  return {state,rows,options,docs,open,call:open(),db};
}

test("正式营业按商品核价：保留正常券，两批验收券留档但不可再用",async()=>{
  const collection="checkout_p5_cart_store01";
  const policy={collection,shopOwner:owner("second"),returnValidCoupons:true,edition:"retail01"};
  for(const n of [0,1,2]){
    const {open,docs}=fixture(false,collection);
    const ticket=docs("wallet")[0][0];
    if(n)ticket.id="campaign-"+hash([appid,n]);
    const buyer=open("shopper",policy);
    const result=await buyer(preview());
    const due=n?9800:8800;
    assert.equal(result.bill.due,due);
    assert.equal((await buyer(submit(result.key))).order.bill.due,due);
    assert.equal(docs("wallet")[0][0].status,n?"available":"held");
    assert.equal(docs("trial").length,0);
    assert.throws(()=>open("shopper",{...policy,maxDue:1}));
  }
});

test("P5 双微信订单隔离验收：仅原顾客和店主、仅测试单、到期停用",async()=>{
  const {run}=await import("./checkout_p5_center_trial.cjs");
  const {db,docs}=fixture(false,"checkout_p5_cart_center01");
  const p={appid,env,start:at,owner:owner("second"),identityBatch:"batch",guest:sha("batch"+owner("shopper"))};
  const call=(user,action,orderId,time=at)=>run(p,{action,offset:0,orderId},
    {environment:{WX_APPID:appid,WX_OPENID:user}},{database:()=>db,
      getWXContext:()=>({ENV:env,OPENID:user,APPID:appid})},()=>time);
  assert.ok((await call("other","myOrders")).denied);
  assert.ok((await call("shopper","shopOrders")).denied);
  assert.ok((await call("second","submit")).denied);
  const [o]=(await call("shopper","myOrders")).orders;
  assert.equal(o.status,"paid");
  assert.equal((await call("second","shopOrders")).orders.length,2);
  assert.ok((await call("shopper","confirmPickup",o.id)).denied);
  assert.equal((await call("second","confirmPickup",o.id)).order.pickedUpAt,at);
  assert.equal((await call("shopper","myOrders")).orders[0].pickedUpAt,at);
  assert.ok((await call("second","shopOrders",null,at+7200000)).expired);
  assert.equal(docs("order").length,2);
});

test("本人核价：两份 49 元用本人券后 88 元，不信任手机传来的价格、身份或权限",async()=>{
  const {call,open,docs,state}=fixture();
  for(const event of [{...preview(),due:1},{...preview(),openid:"shopper"},
    {action:"preview",lines:[{...preview().lines[0],price:1}]},{...preview(),envName:"other"},
    preview(1,0),{action:"refund",key:"0".repeat(32)}])
    assert.deepEqual(await call(event),{denied:true});
  assert.deepEqual(await call(preview(),"second"),{denied:true});
  assert.deepEqual(await open("unknown")(preview()),{denied:true});
  assert.equal(state.docs.size,1);
  const a=await call({...preview(),userInfo:{openId:"second"},envName:env});
  assert.equal(a.bill.due,8800);
  assert.equal(a.bill.subtotal,9800);
  assert.equal(a.bill.original,12000);
  assert.doesNotMatch(JSON.stringify(a),/individual-ticket|shopper|openid|mchid/);
  assert.equal((await open("second")(preview())).bill.due,9800);
  assert.deepEqual(await open("second")(submit(a.key)),{denied:true});
  assert.deepEqual(await open("second")(resolve(a.key)),{denied:true});
  assert.equal(docs("wallet")[0][0].status,"available");
  assert.equal(docs("order").length,0);
});

test("相同购物车并发核价、建单只锁一次；重启、停收和超时仍能找回未决单",async()=>{
  const {call,open,docs,state,options}=fixture();
  const [a,b]=await Promise.all([call(preview()),open()(preview())]);
  assert.equal(a.key,b.key);
  const results=await Promise.all([call(submit(a.key)),open()(submit(b.key))]);
  assert.deepEqual(results[0],results[1]);
  assert.equal(results[0].order.status,"pending");
  assert.equal(results[0].order.bill.due,8800);
  assert.equal(docs("order").length,1);
  assert.equal(docs("wallet")[0][0].orderId,results[0].order.id);
  assert(state.retries>=2);
  assert.doesNotMatch(JSON.stringify([...state.docs.values()]),/shopper/);
  options.now+=20*60000;
  options.enabled=false;
  assert.equal((await open()(resolve(a.key))).order.confirming,true);
  assert.equal((await open()(preview())).pending,true);
  assert.deepEqual(await open()(preview(2)),{denied:true});
  assert.equal(docs("wallet")[0][0].status,"held");
});

test("不同购物车竞争同一张券：只建一单，另一单不能悄悄改为原价",async()=>{
  const {call,open,docs}=fixture();
  const a=await call(preview()),b=await call(preview(2));
  const replies=await Promise.all([call(submit(a.key)),open()(submit(b.key))]);
  assert.equal(replies.filter(r=>r.abandoned).length,1);
  assert.equal(docs("order").length,1);
  assert.equal(docs("order")[0].due,8800);
  assert.equal(docs("wallet")[0][0].orderId,docs("order")[0].out_trade_no);
});

function phones(open,payment=p=>p.fail()){
  const id=sku(1),actions=[];
  const events={confirmations:0,launches:0,messages:[]};
  function device(withCoupon){
    const app={lines:{[id]:2},busy:new Set(),unchecked:new Set(),key:"local",
      snapshots:{},saveDisplay(){},badge(){}};
    const storage=new Map(),service=open();
    const platform={getStorageSync:key=>storage.get(key),setStorageSync:(k,v)=>storage.set(k,v),
      showModal(o){events.confirmations++;o.success({confirm:true});},showToast(o){events.messages.push(o.title);},
      requestPayment(o){events.launches++;payment(o);}};
    const api=cartCheckout({application:()=>app,platform,cashier,wait:async()=>{},
      call:(action,data)=>{actions.push(action);return service({action,...data});}});
    return {...api,app,visit:{},data:{count:2,total:withCoupon?"88.00":"98.00",
      couponLines:withCoupon?[{label:"满80减10元",amount:"¥10.00"}]:[],
      lines:[{id,qty:2,checkedItem:true,name:"合成猫粮1",spec:"1.5kg",saleUnit:"件",price:"49.00",originalPrice:60}]},
      setData(p){Object.assign(this.data,p);},async reload(){}};
  }
  return {device,events,actions};
}

test("手机结算与顾客后台联通：另一台手机没有本地记录且券已锁时只查原单",async()=>{
  const {open,docs}=fixture();
  const {device,events,actions}=phones(open);
  const first=device(true);
  await first.checkout();
  assert.equal(events.confirmations,1);
  assert.equal(docs("order").length,1);
  actions.length=0;
  const next=device(false);
  await next.checkout();
  assert.equal(actions[0],"preview");
  assert(actions.includes("resolve")&&!actions.includes("submit"));
  assert.match(next.data.paymentHint,/确认中/);
  assert.equal(events.confirmations,1);
  assert.equal(events.launches,0);
  assert.equal(docs("order").length,1);
});

test("缺少到账凭据、金额不符、未核销都不能确认支付或再建同单",async()=>{
  const {call,docs}=fixture();
  const {key}=await call(preview());
  const {order}=await call(submit(key));
  const locked=docs("order")[0];
  locked.status="paid";
  assert.equal((await call(resolve(key))).order.status,"review");
  assert.equal((await call(preview())).key,key);
  locked.transaction_id="receipt-test";
  locked.confirmation={transaction:locked.transaction_id,orderId:order.id,payer:owner("shopper"),
    amount:8800,currency:"CNY",confirmedAt:at};
  assert.equal((await call(resolve(key))).order.status,"review");
  docs("wallet")[0][0].status="redeemed";
  locked.confirmation.amount=1;
  assert.equal((await call(resolve(key))).order.status,"review");
  locked.confirmation.amount=8800;
  // An order-local proof without the corresponding merchant transaction is not enough.
  const reply=await call(resolve(key));
  assert.equal(reply.order.status,"review");
  assert.equal(reply.order.receipt,undefined);
  assert.doesNotMatch(JSON.stringify(reply),/receipt-test|individual-ticket|payer/);
});

test("事务中断不留孤立锁券，提交成功但丢回执可查回，恢复先到则旧请求失效",async()=>{
  for(const failWrite of [1,2,3]){
    const {call,open,docs,options}=fixture();
    const {key}=await call(preview());
    options.failWrite=failWrite;
    assert.deepEqual(await call(submit(key)),{unavailable:true});
    assert.equal(docs("order").length,0);
    assert.equal(docs("wallet")[0][0].status,"available");
    options.failWrite=0;
    assert.deepEqual(await open()(resolve(key)),{abandoned:true});
    assert.deepEqual(await call(submit(key)),{abandoned:true});
  }
  const {call,open,docs,options}=fixture();
  const {key}=await call(preview());
  options.lost=true;
  assert.deepEqual(await call(submit(key)),{unavailable:true});
  assert.equal((await open()(resolve(key))).order.id,docs("order")[0].out_trade_no);
});

test("同时收到恢复和提交，最终只能是同一张订单或完整撤销，不存在半笔订单",async()=>{
  for(const first of [submit,resolve]){
    const {call,open,docs}=fixture();
    const {key}=await call(preview());
    const other=first===submit?resolve:submit;
    const [a,b]=await Promise.all([call(first(key)),open()(other(key))]);
    assert.deepEqual(a,b);
    assert.deepEqual(await open()(resolve(key)),a);
    if(a.abandoned){
      assert.equal(docs("order").length,0);
      assert.equal(docs("wallet")[0][0].status,"available");
    }else{
      assert.equal(docs("order").length,1);
      assert.equal(docs("wallet")[0][0].orderId,a.order.id);
    }
  }
});

test("货架换价、换批、缺货、失效、超限和批次摘要不符，不创建订单",async()=>{
  for(const change of ["price","revision","stock","expired","limit","digest"]){
    const {call,open,rows,options,docs}=fixture();
    const {key}=await call(preview());
    if(change==="price")rows[0].discountPrice=48;
    if(change==="revision")rows[1].quantity++;
    if(change==="stock")rows[0].quantity=1;
    if(change==="expired")options.now+=900000;
    const service=open("shopper",change==="limit"?{maxDue:8799}:change==="digest"?{revision:sha("wrong")}:{});
    const reply=await service(submit(key));
    assert(reply.abandoned||reply.unavailable,change);
    assert.equal(docs("order").length,0);
    assert.equal(docs("wallet")[0][0].status,"available");
  }
});

// Offline only: both pairs are generated per test process, never merchant keys.
const provider=generateKeyPairSync("rsa",{modulusLength:2048});
const merchant=generateKeyPairSync("rsa",{modulusLength:2048});
function checkout(oneCent=false,table=collection){
  const f=fixture(oneCent,table),{options}=f;
  const calls=[],notifyUrl="https://example.invalid/cart/notice";
  const mock={state:"NOTPAY",payer:"shopper",amount:8800,transaction:"transaction-1",enabled:true};
  function packet(data){
    const raw=Buffer.from(data===null?"":JSON.stringify(data));
    const timestamp=String(Math.floor(options.now/1000));
    const signature=sign("RSA-SHA256",Buffer.from([timestamp,"nonce",raw.toString(),""].join("\n")),
      provider.privateKey).toString("base64");
    return {status:data===null?204:200,raw,headers:{"Wechatpay-Serial":"offline",
      "Wechatpay-Timestamp":timestamp,"Wechatpay-Nonce":"nonce","Wechatpay-Signature":signature}};
  }
  options.payment={appid,mchid,env,notifyUrl,platform:{publicKey:provider.publicKey,serial:"offline"},
    enabled:()=>mock.enabled,async exchange(action,body){
      calls.push({action,body});
      if(mock.fail===action)throw Error("offline");
      if(action==="prepay"){
        const launch=launchParams(appid,mock.mixed?"wrong":"offline-session",merchant.privateKey,options.now);
        mock.onStart?.();
        return {...packet({prepay_id:"offline-session"}),launch:{...launch,appId:appid,extra:"private"}};
      }
      if(action==="close"){
        mock.onClose?.();
        return packet(null);
      }
      assert.equal(action,"query");
      const data={appid,mchid,out_trade_no:body.out_trade_no,trade_state:mock.state};
      if(mock.state==="SUCCESS")Object.assign(data,{trade_type:"JSAPI",transaction_id:mock.transaction,
        payer:{openid:mock.payer},amount:{total:mock.amount,payer_total:mock.amount,currency:"CNY",payer_currency:"CNY"}});
      const reply=packet({...data,...mock.override});
      if(mock.tamper)reply.raw[0]^=1;
      return reply;
    }};
  return {...f,call:f.open(),mock,calls,notifyUrl,packet};
}

test("订单中心按时间倒序分页，跨顾客只允许店主查询，空页不混单",async()=>{
  const {open,options}=fixture();
  const policy={shopOwner:owner("second"),maxDue:100000};
  const buyer=open("shopper",policy),shop=open("second",policy);
  const ids=[];
  for(let i=0;i<12;i++){
    options.now++;
    const call=i===11?shop:buyer;
    const {key}=await call(preview(1+i%2,1+Math.floor(i/2)));
    ids.unshift((await call(submit(key))).order.id);
  }
  const page=(call,offset,action="myOrders")=>call({action,offset});
  const first=await page(buyer,0),last=await page(buyer,10);
  assert.equal(first.more,true);
  assert.equal(last.more,false);
  assert.deepEqual([...first.orders,...last.orders].map(o=>o.id),ids.slice(1));
  assert.deepEqual((await page(shop,0)).orders.map(o=>o.id),ids.slice(0,1));
  assert.deepEqual((await page(shop,0,"shopOrders")).orders.map(o=>o.id),ids.slice(0,10));
  assert.deepEqual((await page(shop,10,"shopOrders")).orders.map(o=>o.id),ids.slice(10));
  assert.deepEqual((await page(buyer,20)).orders,[]);
});

test("顾客仅见本人；交货需店主权限、开放开关、已付凭证，重复确认不重复写入",async()=>{
  const {open,docs,mock,calls,options}=checkout();
  const policy={shopOwner:owner("second")};
  const buyer=open("shopper",policy),shop=open("second",policy);
  const mine={action:"myOrders",offset:0},all={action:"shopOrders",offset:0};
  const {key}=await buyer(preview());
  const {order}=await buyer(submit(key));
  const pickup={action:"confirmPickup",orderId:order.id};
  assert.equal((await buyer(mine)).orders[0].status,"pending");
  assert.deepEqual((await shop(mine)).orders,[]);
  for(const e of [all,pickup,{...mine,offset:-1},{...mine,shopOwner:owner("shopper")}])
    assert.ok((await buyer(e)).denied);
  assert.ok((await open("second")(all)).denied);
  options.pickup=true;
  assert.ok((await shop(pickup)).denied);
  mock.state="SUCCESS";
  await buyer(resolve(key));
  const before=calls.length;
  options.pickup=false;
  assert.ok((await shop(pickup)).denied);
  options.pickup=true;
  assert.ok((await buyer(pickup)).denied);
  for(const patch of [{refund:true},{review:true},{confirmation:null},{checkoutKey:"z"}]){
    const original=structuredClone(docs("order")[0]);
    Object.assign(docs("order")[0],patch);
    assert.ok((await shop(pickup)).denied);
    assert.equal((await shop(all)).orders[0].status,"review");
    for(const field of Object.keys(patch))docs("order")[0][field]=original[field];
  }
  const list=await shop(all);
  assert.equal(list.orders[0].receipt.amount,8800);
  assert.doesNotMatch(JSON.stringify(list),/openid|transaction|checkoutKey|individual-ticket|mchid/);
  options.failWrite=1;
  assert.ok((await shop(pickup)).unavailable);
  assert.equal(docs("order")[0].pickup,undefined);
  options.failWrite=0;
  const [a,b]=await Promise.all([shop(pickup),shop(pickup)]);
  assert.equal(a.order.pickedUpAt,at);
  assert.deepEqual(a,b);
  options.now+=1000;
  assert.deepEqual(await shop(pickup),a);
  assert.equal((await buyer(mine)).orders[0].pickedUpAt,at);
  assert.equal(docs("wallet")[0][0].status,"redeemed");
  assert.equal(docs("transaction").length,1);
  assert.equal(calls.length,before);
});

for(const due of [8800,1])test("购物车到收银台："+due+"分，原单查实后才清车和核销",async()=>{
  const {open,mock,docs,calls}=checkout(due===1);
  mock.amount=due;
  let launch;
  const {device,events}=phones(open,p=>{launch=p;p.success();});
  const page=device(true);
  if(due===1){
    page.data.total="0.01";
    page.data.couponLines=[{label:"满98减97.99元",amount:"¥97.99"}];
  }
  await Promise.all([page.checkout(),page.checkout()]);
  assert.equal(events.launches,1);
  assert.equal(launch.package,"prepay_id=offline-session");
  assert.equal(docs("order").length,1);
  assert.equal(docs("order")[0].due,due);
  assert.equal(page.app.lines[sku(1)],2);
  assert.match(page.data.paymentHint,/确认中/);
  assert.equal(docs("wallet")[0][0].status,"held");
  mock.state="SUCCESS";
  await page.restoreCheckout();
  assert.deepEqual(page.app.lines,{});
  assert.equal(events.messages.at(-1),"已付款 ¥"+(due/100).toFixed(2));
  assert.equal(docs("order").length,1);
  assert.equal(docs("wallet")[0][0].status,"redeemed");
  assert.equal(events.launches,1);
  assert.equal(calls.filter(c=>c.action==="prepay").length,1);
});

test("并发提交只返回一份收银台参数，券后 88 元；停收后查单、流水和核销只记一次",async()=>{
  const {call,open,docs,state,calls,notifyUrl,options,mock}=checkout();
  const {key}=await call(preview());
  const responses=await Promise.all([call(submit(key)),open()(submit(key))]);
  assert.equal(responses.filter(r=>r.launch).length,1);
  const {order,launch}=responses.find(r=>r.launch);
  assert.equal(launch.package,"prepay_id=offline-session");
  assert.equal(launch.extra,undefined);
  assert.equal(order.confirming,false);
  assert.deepEqual(calls,[{action:"prepay",body:{appid,mchid,out_trade_no:order.id,description:"门店自提",
    payer:{openid:"shopper"},amount:{total:8800,currency:"CNY"},notify_url:notifyUrl,
    time_expire:new Date(at+900000).toISOString().replace(".000Z","+00:00")}}]);
  assert.equal(docs("wallet")[0][0].status,"held");
  assert.deepEqual(await call({action:"recover",key}),{denied:true});
  assert.deepEqual(await call({...resolve(key),trade_state:"SUCCESS"}),{denied:true});
  assert.deepEqual(await open("second")(resolve(key)),{denied:true});
  assert.equal(calls.length,1);
  options.enabled=mock.enabled=false;
  mock.state="SUCCESS";
  const paid=await Promise.all([open()(resolve(key)),call.recover(owner("shopper"),key)]);
  assert.deepEqual(paid[0],paid[1]);
  assert.equal(paid[0].order.status,"paid");
  assert.deepEqual(paid[0].order.receipt,{amount:8800,currency:"CNY",orderId:order.id,confirmedAt:at});
  assert.doesNotMatch(JSON.stringify(paid),/transaction-1|individual-ticket|payer|paySign/);
  assert.equal(docs("transaction").length,1);
  assert.equal(docs("wallet")[0][0].status,"redeemed");
  assert.equal((await call(submit(key))).order.status,"paid");
  assert.equal(calls.filter(c=>c.action==="prepay").length,1);
  assert.doesNotMatch(JSON.stringify([...state.docs.values()]),/shopper|offline-session|paySign|signature/i);
});

test("提交回执丢失、串会话或中途停收时不调起；错签、断网与未支付都不放券",async()=>{
  for(const mode of ["lost","mixed","stopped"]){
    const {call,open,docs,calls,mock}=checkout();
    const {key}=await call(preview());
    if(mode==="lost")mock.fail="prepay";
    if(mode==="mixed")mock.mixed=true;
    if(mode==="stopped")mock.onStart=()=>{mock.enabled=false;};
    assert.equal((await call(submit(key))).launch,undefined);
    assert.equal((await open()(submit(key))).launch,undefined);
    assert.equal((await call(resolve(key))).order.status,"pending");
    mock.state="SUCCESS";
    mock.tamper=true;
    assert.equal((await call(resolve(key))).order.status,"pending");
    mock.fail="query";
    assert.equal((await call(resolve(key))).order.status,"pending");
    assert.equal(docs("wallet")[0][0].status,"held");
    assert.equal(docs("transaction").length,0);
    assert.equal(calls.filter(c=>c.action==="prepay").length,1);
  }
});

test("到期并发补查只关一次，受理不放券；确认 CLOSED 后才释放，原引用不可再付",async()=>{
  const {call,open,mock,docs,calls,options}=checkout();
  const {key}=await call(preview());
  const {order}=await call(submit(key));
  options.now=order.until-1;
  assert.equal((await call(resolve(key))).order.status,"pending");
  assert(!calls.some(c=>c.action==="close"));
  options.now++;
  await Promise.all([open()(resolve(key)),call.recover(owner("shopper"),key)]);
  assert.deepEqual(calls.filter(c=>c.action==="close"),[{action:"close",body:{mchid,out_trade_no:order.id}}]);
  assert.equal(calls.at(-1).action,"query");
  assert.equal(docs("order")[0].status,"pending");
  assert.equal(docs("wallet")[0][0].status,"held");
  mock.state="CLOSED";
  assert.equal((await open()(resolve(key))).order.status,"closed");
  assert.equal(docs("wallet")[0][0].status,"available");
  assert.equal(docs("wallet")[0][0].orderId,undefined);
  assert.equal((await call(submit(key))).order.status,"closed");
  assert.equal(calls.filter(c=>c.action==="prepay").length,1);
  const again=await call(preview());
  assert.notEqual(again.key,key);
  assert.equal(again.bill.due,8800);
});

test("关单时查到迟到的成功照常核销；查不到结果时继续保留券",async()=>{
  for(const state of ["SUCCESS","offline"]){
    const {call,docs,mock,options}=checkout();
    const {key}=await call(preview());
    await call(submit(key));
    options.now+=900000;
    mock.onClose=()=>{if(state==="offline")mock.fail="query";else mock.state=state;};
    const {order}=await call.recover(owner("shopper"),key);
    assert.equal(order.status,state==="SUCCESS"?"paid":"pending");
    assert.equal(docs("wallet")[0][0].status,state==="SUCCESS"?"redeemed":"held");
  }
});

test("支付人、商户、金额或原单冲突转复核；不同顾客不能共用同一微信流水",async()=>{
  for(const mismatch of [{payer:"other"},{amount:1},{override:{mchid:"other"}},
    {override:{out_trade_no:"other"}},{override:{trade_type:"NATIVE"}}]){
    const {mock,call,docs}=checkout();
    const {key}=await call(preview());
    await call(submit(key));
    Object.assign(mock,{state:"SUCCESS"},mismatch);
    assert.equal((await call(resolve(key))).order.status,"review");
    assert.equal(docs("transaction").length,0);
    assert.equal(docs("wallet")[0][0].status,"held");
  }
  const {mock,open,call,docs}=checkout();
  const {key}=await call(preview());
  await call(submit(key));
  mock.state="SUCCESS";
  assert.equal((await call(resolve(key))).order.status,"paid");
  const second=open("second");
  mock.payer="second";
  mock.amount=9800;
  const another=await second(preview());
  await second(submit(another.key));
  assert.equal((await second(resolve(another.key))).order.status,"review");
  assert.equal(docs("transaction").length,1);
});

test("核销或释放写入中断整体回滚，重启后按原单补偿，不再预支付",async()=>{
  for(const state of ["SUCCESS","CLOSED"]){
    const {call,open,mock,calls,options,docs}=checkout();
    const {key}=await call(preview());
    await call(submit(key));
    mock.state=state;
    options.failWrite=state==="SUCCESS"?3:2;
    assert.deepEqual(await call(resolve(key)),{unavailable:true});
    assert.equal(docs("transaction").length,0);
    assert.equal(docs("order")[0].status,"pending");
    assert.equal(docs("wallet")[0][0].status,"held");
    options.failWrite=0;
    const result=await open().recover(owner("shopper"),key);
    assert.equal(result.order.status,state==="SUCCESS"?"paid":"closed");
    assert.equal(docs("wallet")[0][0].status,state==="SUCCESS"?"redeemed":"available");
    assert.equal(calls.filter(c=>c.action==="prepay").length,1);
  }
});

const timerEvent={Type:"Timer",TriggerName:"cart-only"};
async function backendFixture(overrides={},bind,startFromCart=false,table=collection){
  const f=checkout(table==="checkout_p5_cart_centmall01",table);
  const {options,packet,mock}=f;
  options.bind=bind;
  Object.assign(mock,overrides);
  const apiV3Key=randomBytes(32),http=[];
  const refundUrl="https://api.mch.weixin.qq.com/v3/refund/domestic/refunds";
  const base="https://api.mch.weixin.qq.com/v3/pay/transactions/";
  options.merchant={...options.payment,notifyUrl:"https://example.invalid/p5/cart/notify",
    platform:{...options.payment.platform,apiV3Key},
    createSdk:()=>({appid,mchid,createHttp(service){this.http=service;},
      async transactions_jsapi(body){
        const r=await this.http.post(base+"jsapi",mock.changeAmount?{...body,amount:{total:1,currency:"CNY"}}:body,{});
        const launch=launchParams(appid,r.data.prepay_id,merchant.privateKey,options.now);
        return {status:r.status,data:{appId:appid,...launch}};
      },
      query({out_trade_no}){return this.http.get(base+"out-trade-no/"+out_trade_no+"?mchid="+mchid,{});},
      refunds(body){return this.http.post(refundUrl,body,{});},
      find_refunds(ref){return this.http.get(refundUrl+"/"+ref,{});},
      close(ref){return this.http.post(base+"out-trade-no/"+ref+"/close",{mchid},{});}
    }),
    async request(url,{method,body,redirect}){
      assert.equal(redirect,"error");
      http.push({url,method});
      if(url.startsWith(refundUrl)){
        const o=f.docs("order")[0],ref=o.refund.out_refund_no;
        if(method==="POST"){
          mock.post=JSON.parse(body);
          if(mock.lostSubmit)throw Error("lost");
        }else if(mock.queryDown)throw Error("offline");
        const reply=packet({transaction_id:o.transaction_id,out_trade_no:o.out_trade_no,
          out_refund_no:ref,refund_id:"refund-1",channel:"ORIGINAL",
          status:method==="POST"?"SUCCESS":mock.refundState??"SUCCESS",
          amount:{total:o.due,payer_total:o.due,refund:o.due,payer_refund:o.due,currency:"CNY"},
          ...(method==="POST"?mock.submitOverride:mock.refundOverride)});
        if(mock.tamperRefund&&method==="GET")reply.raw[0]^=1;
        return new Response(reply.raw,{status:200,headers:reply.headers});
      }
      const action=method==="GET"?"query":url.endsWith("/close")?"close":"prepay";
      const params=body?JSON.parse(body):{};
      if(action!=="prepay")params.out_trade_no=url.split("out-trade-no/")[1].slice(0,32);
      const result=await options.payment.exchange(action,params);
      return new Response(result.status===204?null:result.raw,{status:result.status,headers:result.headers});
    }};
  const notification=(ref,notice,relay)=>async(patch={},badSignature=false,path="/p5/cart/notify")=>{
    const message={appid,mchid,out_trade_no:ref,trade_type:"JSAPI",trade_state:"SUCCESS",
      payer:{openid:"shopper"},transaction_id:"transaction-1",
      amount:{total:8800,payer_total:8800,currency:"CNY",payer_currency:"CNY"},...patch};
    const nonce=randomBytes(6).toString("hex");
    const cipher=createCipheriv("aes-256-gcm",apiV3Key,Buffer.from(nonce));
    cipher.setAAD(Buffer.from("transaction"));
    const encrypted=Buffer.concat([cipher.update(JSON.stringify(message)),cipher.final(),cipher.getAuthTag()]);
    const p=packet({event_type:"TRANSACTION.SUCCESS",resource_type:"encrypt-resource",resource:{
      algorithm:"AEAD_AES_256_GCM",original_type:"transaction",associated_data:"transaction",
      nonce,ciphertext:encrypted.toString("base64")}});
    const headers=Object.fromEntries(Object.entries(p.headers).map(([k,v])=>[k.toLowerCase(),v]));
    if(badSignature)headers["wechatpay-signature"]="invalid";
    return relay({method:"POST",url:path,headers:{...headers,"content-type":"application/json"},
      async *[Symbol.asyncIterator](){yield p.raw;}},async event=>({
        requestId:"offline",statusCode:200,result:await notice(event)
      }));
  };
  if(startFromCart)return {...f,http,notification};
  const call=f.open();
  const {key}=await call(preview());
  const result=await call(submit(key));
  const ref=result.order.id;
  const invoke=notification(ref,call.notice,bind?.relay??cartNoticeRelay);
  return {...f,call,invoke,result,http,key,ref};
}

async function retailTimer(t){
  const table="checkout_p5_cart_store01";
  const f=await backendFixture({},undefined,true,table);
  const {options,rows,db}=f;
  const prior=process.env.TCB_ENV;
  process.env.TCB_ENV=env;
  t.after(()=>{if(prior===undefined)delete process.env.TCB_ENV;else process.env.TCB_ENV=prior;});
  t.mock.method(Date,"now",()=>options.now);
  const policy={appid,mchid,env,collection:table,shopOwner:owner("second"),edition:"retail01",
    audience:"customers",access:"customers",maxAge:108000000,maxDue:999999999,returnValidCoupons:true};
  const cfg={policy,live:true,floor:at,root:"offline",pair:{appid,env,owner:policy.shopOwner}};
  const date=new Date(at+28800000).toISOString().slice(0,10);
  const raw=JSON.stringify({version:1,date,tree:[["猫粮",[]]],rows});
  const images=Object.fromEntries(rows.flatMap(r=>[r.thumb,...r.gallery]).map(k=>[k,"a".repeat(32)]));
  const fileContent=Buffer.from(JSON.stringify({raw,revision:sha(raw),updatedAt:at,allowed:[],root:cfg.root,images}));
  const calls={order:0,pay:0,forward:0};
  const cloud=role=>({database:()=>db,getWXContext:()=>({}),downloadFile:async()=>{
    calls[role]++;
    return {fileContent};
  }});
  options.merchant.notifyUrl="https://example.invalid/p5/wechat/notify";
  const receive=await paymentHost(cloud("pay"),cfg,options.merchant);
  const handler=bindStore(cloud("order"),cfg,assert.fail,assert.fail,async (target,request)=>{
    assert.equal(target,env);
    calls.forward++;
    return {requestId:"offline",result:await receive({_action:"store_timer",request})};
  });
  const tick=extra=>handler({Type:"Timer",TriggerName:triggerName,...extra});
  const buyer=f.open("shopper",{...policy,access:"members"});
  const shop=f.open("second",{...policy,access:"members"});
  return {...f,cfg,tick,buyer,shop,receive,counts:calls};
}

test("营业补查：全天空闲只读到期标记，不取商品清单、不交接、不写单",async t=>{
  const {tick,state,options,counts,http}=await retailTimer(t);
  const before=structuredClone(state.docs);
  for(let i=0;i<1440;i++){
    assert.deepEqual(await tick(),{checked:0,attention:0,failed:0});
    options.now+=60000;
  }
  assert.deepEqual(counts,{order:0,pay:0,forward:0});
  assert.equal(state.probes,2880);
  assert.deepEqual(state.docs,before);
  assert.equal(http.length,0);
});

test("营业补查：到期即查原支付，退款丢回执后仅查退一次，完成后恢复空闲",async t=>{
  const {tick,buyer,shop,options,counts,docs,mock,calls,http}=await retailTimer(t);
  const {key}=await buyer(preview());
  const {order}=await buyer(submit(key));
  mock.state="SUCCESS";
  options.now=docs("order")[0].next-1;
  assert.equal((await tick()).checked,0);
  assert.equal(counts.order,0);
  options.now++;
  assert.equal((await tick()).checked,1);
  assert.equal(docs("order")[0].status,"paid");
  assert.equal(docs("wallet")[0][0].status,"redeemed");
  assert.deepEqual(calls.map(c=>c.action),["prepay","query"]);
  assert.deepEqual(counts,{order:1,pay:1,forward:1});
  options.refund=true;
  mock.lostSubmit=mock.queryDown=true;
  assert.equal((await shop({action:"refundOrder",orderId:order.id})).order.status,"refunding");
  mock.queryDown=false;
  const before=http.length;
  options.now=docs("order")[0].next-1;
  assert.equal((await tick()).checked,0);
  assert.equal(counts.forward,1);
  options.now++;
  assert.equal((await tick()).checked,1);
  assert.equal(docs("order")[0].status,"paid");
  assert.equal(docs("order")[0].refund.status,"refunded");
  assert.equal((await buyer({action:"myOrders",offset:0})).orders[0].status,"refunded");
  assert.equal(docs("wallet")[0][0].status,"available");
  options.now+=60000;
  assert.equal((await tick()).checked,0);
  assert.deepEqual(counts,{order:2,pay:2,forward:2});
  assert.equal(http.filter(r=>r.method==="POST"&&r.url.includes("/refund/")).length,1);
  assert.deepEqual(http.slice(before).map(r=>r.method),["GET"]);
});

test("营业补查：预查询异常不能吞掉到期支付，异常响应不能视作空闲",async t=>{
  const {tick,buyer,options,counts,docs,mock}=await retailTimer(t);
  const {key}=await buyer(preview());
  await buyer(submit(key));
  options.now+=60000;
  options.probeError=true;
  mock.state="SUCCESS";
  assert.equal((await tick()).checked,1);
  assert.equal(docs("order")[0].status,"paid");
  options.probeError=false;
  const failures=[{},{data:[],code:"FAILED"},{data:[],errCode:-1},{data:[],total:1},
    {data:[],success:false},{data:[],ok:false}];
  for(const reply of failures){
    options.badProbe=reply;
    options.now+=60000;
    assert.equal((await tick()).checked,0);
  }
  const expected=1+failures.length;
  assert.deepEqual(counts,{order:expected,pay:expected,forward:expected});
});

test("营业补查：空闲后到达的支付通知能立即唤醒原单，重复通知不会重复查款",async t=>{
  const {tick,buyer,options,counts,docs,mock,notification,calls,receive}=await retailTimer(t);
  const {relay,path}=await import("./checkout_p5_notice.mjs");
  const {key}=await buyer(preview());
  await buyer(submit(key));
  const notify=notification(docs("order")[0].out_trade_no,receive,relay);
  assert.equal((await tick()).checked,0);
  assert.ok(docs("order")[0].next>options.now);
  mock.state="SUCCESS";
  assert.equal((await notify({},false,path)).status,204);
  assert.equal((await tick()).checked,1);
  assert.equal((await notify({},false,path)).status,204);
  assert.equal((await tick()).checked,0);
  assert.deepEqual(counts,{order:1,pay:1,forward:1});
  assert.deepEqual(calls.map(c=>c.action),["prepay","query"]);
  assert.equal(docs("transaction").length,1);
});

test("营业补查：无权或未营业不读订单，忽略其他商户、未尝试和已终止的记录",async t=>{
  const {tick,cfg,state,counts}=await retailTimer(t);
  assert.ok((await tick({userInfo:{}})).denied);
  assert.ok((await tick({action:"simulate"})).denied);
  assert.ok((await tick({TriggerName:"other"})).denied);
  cfg.live=false;
  assert.ok((await tick()).locked);
  assert.equal(state.probes,undefined);
  cfg.live=true;
  for(const change of [{mchid:"other"},{appid:"other"},{attempted:false},{next:0},{next:null},{status:"closed"}]){
    state.docs.set(String(state.docs.size),{kind:"order",value:{appid,mchid,status:"pending",attempted:true,next:at,...change}});
  }
  assert.equal((await tick()).checked,0);
  assert.equal(state.probes,2);
  assert.deepEqual(counts,{order:0,pay:0,forward:0});
  cfg.policy.access="members";
  await assert.rejects(tick(),/营业配置未确认/);
  assert.equal(state.probes,2);
  assert.equal(counts.forward,0);
});

test("限量券：店主开关、最后一张并发争抢、重复领取和库存写入失败回滚",async()=>{
  const {open,docs,options}=fixture();
  const [ticket]=docs("wallet")[0].splice(0);
  const cfg={shopOwner:owner("second"),ticketCampaign:{id:7,terms:ticket.terms},
    members:[owner("second"),owner("shopper"),owner("third")]};
  const shop=open("second",cfg),a=open("shopper",cfg),b=open("third",cfg);
  const start={action:"startTickets",campaignId:7},take={action:"claimTicket",campaignId:7};
  assert.ok((await a(start)).denied);
  assert.ok((await shop(start)).ok);
  assert.ok((await a({...take,campaignId:9})).denied);
  options.failWrite=2;
  assert.ok((await a(take)).unavailable);
  assert.equal(docs("wallet").flat().length,0);
  options.failWrite=0;
  const replies=await Promise.all([a(take),b(take),a(take)]);
  assert.equal(replies.filter(r=>r.message==="领取成功").length,1);
  assert.equal(docs("wallet").flat().length,1);
  assert.equal(docs("campaign")[0].issued,1);
});

test("商城整合：同一钱包贯穿估价、支付、提货、退货返券和再核价",async()=>{
  const {integratedPhone}=await import("./checkout_p5_cart_phone.mjs");
  const files=await integratedPhone({appid,env});
  for(const [key,src] of files)if(key.endsWith(".js"))new Function(src);
  const {open,mock,options,docs}=await backendFixture({},undefined,true);
  const [seed]=docs("wallet")[0].splice(0);
  const policy={shopOwner:owner("second"),returnValidCoupons:true,ticketCampaign:{id:7,terms:seed.terms}};
  const buyer=open("shopper",policy),shop=open("second",policy);
  const wx={cloud:{init(){},async callFunction({name,data}){
    assert.equal(name,"checkoutP5CartOrder");
    return {result:await buyer(data)};
  }}};
  const service={},wallet={};
  new Function("module","wx",files.get("mini/cart_service.js"))(service,wx);
  new Function("module","require","Date",files.get("mini/demo_wallet.js"))(wallet,
    k=>{assert.equal(k,"./cart_service");return service.exports;},class extends Date{static now(){return at;}});
  const w=wallet.exports;
  await w.refresh();
  assert.equal(w.list().length,0);
  const desk={},shopService={};
  const shopWx={showModal:o=>o.success({confirm:true}),cloud:{init(){},
    callFunction:async({data})=>({result:await shop(data)})}};
  new Function("module","wx",files.get("mini/cart_service.js"))(shopService,shopWx);
  const load=k=>k==="../desk"?desk.exports:shopService.exports;
  new Function("module","wx","require",files.get("mini/desk.js"))(desk,shopWx,load);
  let work;
  new Function("Page","wx","require","getApp",files.get("mini/pages/workbench.js"))(
    page=>work=page,shopWx,load,()=>({}));
  work.setData=p=>Object.assign(work.data,p);
  await work.onShow();
  assert.equal(work.data.checkout.paused,false);
  await work.toggleCheckout();
  assert.equal(work.data.checkout.paused,true);
  assert.equal((await buyer(preview())).paused,true);
  await work.toggleCheckout();
  assert.equal(work.data.checkout.paused,false);
  assert.equal(work.data.control.paused,true);
  await work.toggleTickets();
  assert.equal(work.data.control.paused,false);
  await w.refresh();
  assert.equal(w.list()[0].available,true);
  assert.equal(await w.take(7),"领取成功");
  assert.match(await w.take(7),/已领取/);
  await work.toggleTickets();
  assert.equal(work.data.control.paused,true);
  assert.equal((await shop({action:"myTickets",offset:0})).control.issued,1);
  const check=async(state,due)=>{
    await w.refresh();
    assert.equal(w.list()[0].state,state);
    assert.equal(w.estimate("98.00")?.due,due);
  };
  assert.deepEqual((await shop({action:"myTickets",offset:0})).items,[]);
  assert.doesNotMatch(JSON.stringify(await service.exports("myTickets",{offset:0})),/individual-ticket|owner|orderId/);
  await check("可使用","¥88.00");
  const device=phones(()=>buyer,p=>{mock.state="SUCCESS";p.success();}).device(true);
  device.refreshTickets=w.refresh;
  await device.checkout();
  assert.deepEqual(device.app.lines,{});
  assert.equal(w.list()[0].state,"已使用");
  const orders=async()=>(await service.exports("myOrders",{offset:0})).orders;
  const [paid]=await orders();
  assert.equal(paid.receipt.amount,8800);
  options.pickup=options.refund=true;
  await shop({action:"confirmPickup",orderId:paid.id});
  assert.ok((await orders())[0].pickedUpAt);
  await shop({action:"refundReturned",orderId:paid.id});
  assert.equal((await orders())[0].status,"refunded");
  await check("可使用","¥88.00");
  assert.equal((await buyer(preview())).bill.due,8800);
  assert.equal(docs("order").length,1);
});

for(const campaignId of [1,2])test("正式候选批次"+campaignId+"：双微信限定一张券，单次交货权限、并发提交、原单退一分且不能再次付款",async()=>{
  const {centPolicy,storeReceiver}=await import("./checkout_p5_store_cent.mjs");
  const {storeShelfEntry,storeTimer}=await import("./checkout_p5_store_access.mjs");
  const table="checkout_p5_cart_store01";
  const {rows,docs,options,mock,calls,http,db,notification}=await backendFixture({amount:1},undefined,true,table);
  docs("wallet")[0].splice(0);
  const id="p-293671614173379063630147159021782648479";
  Object.assign(rows[0],{id,code:"5003",originalPrice:14,discountPrice:9.94});
  Object.assign(rows[1],{originalPrice:14,discountPrice:9.94});
  const sheet=()=>{
    const raw=JSON.stringify({version:1,date:"2026-12-15",tree:[["猫粮",[]]],rows});
    return {raw,revision:sha(raw),updatedAt:at,labels:[{id,scene:"t2_"+"z".repeat(20)}]};
  };
  const shelf=sheet(),shopOwner=owner("second"),identityBatch="f".repeat(32);
  const pair={appid,env,owner:shopOwner,identityBatch,guest:sha(identityBatch+owner("shopper"))};
  const base={appid,env,mchid,shopOwner,revision:shelf.revision,updatedAt:at,maxAge:7200000,
    collection:table,access:"customers"};
  assert.equal(centPolicy(base,shelf,at).maxDue,1);
  for(const change of [{quantity:0},{discountPrice:9.95},{originalPrice:15},{code:"5004"}]){
    const original={...rows[0]};
    Object.assign(rows[0],change);
    assert.throws(()=>centPolicy({...base,revision:sheet().revision},sheet(),at));
    rows[0]=original;
  }
  assert.throws(()=>centPolicy(base,shelf,at+1));
  const host={policy:base,pair,cloud:{database:()=>db},triggerName:campaignId===2?"StoreCheck02":"StoreCheck01",now:()=>options.now};
  const merchant={...options.merchant,notifyUrl:"https://example.invalid/p5/wechat/notify"};
  const transport={merchant,shelf,start:at,allowOrders:()=>options.enabled,allowRefund:()=>options.refund,
    allowPickup:()=>campaignId===2&&options.pickup===true};
  const receive=storeReceiver(host,transport);
  const timer=storeTimer({...host,forward:async request=>({requestId:"offline",
    result:await receive({_action:"store_timer",request})})});
  const tick=()=>timer({Type:"Timer",TriggerName:host.triggerName});
  assert.ok((await timer({Type:"Timer",TriggerName:"other"})).denied);
  assert.ok((await receive({_action:"store_timer",request:{_action:"cart_timer",triggerName:host.triggerName}})).denied);
  assert.equal((await receive({_action:"p5_notice",body:"",headers:{}})).code,"FAIL");
  const as=user=>{
    const run=storeShelfEntry({...host,cloud:{database:()=>db,
      getWXContext:()=>({APPID:appid,ENV:env,OPENID:user})},
      forward:async request=>({requestId:"offline",result:await receive({_action:"store_customer",request})})},shelf);
    return input=>run(input,{environment:{WX_APPID:appid,WX_OPENID:user}});
  };
  const buyer=as("shopper"),shop=as("second"),claim={action:"claimTicket",campaignId};
  const basket={action:"preview",lines:[{id,qty:1}]};
  assert.ok((await as("other")(claim)).denied);
  options.enabled=false;
  assert.ok((await shop({action:"startTickets",campaignId})).denied);
  options.enabled=true;
  assert.ok((await receive({_action:"store_customer",request:{_action:"cart_timer"}})).denied);
  assert.ok((await shop({action:"startTickets",campaignId})).ok);
  assert.ok((await shop(claim)).denied);
  assert.ok(!(await buyer(basket)).key);
  const {storePhone}=await import("./checkout_p5_store.mjs");
  const phone=await storePhone({appid,env},{phone:"13800000000",wechat:"offline",cardImage:Buffer.from("offline")});
  const service={},wallet={};
  new Function("module","wx",phone.get("mini/cart_service.js"))(service,{cloud:{
    init(){},async callFunction({name,data}){
      assert.equal(name,"checkoutStoreOrder");
      return {result:await buyer(data)};
    }
  }});
  new Function("module","require","Date",phone.get("mini/wallet.js"))(wallet,()=>service.exports,
    class extends Date{static now(){return options.now;}});
  await wallet.exports.refresh();
  assert.equal(wallet.exports.list()[0].title,"满9.94减9.93元");
  assert.equal(await wallet.exports.take(campaignId),"领取成功");
  assert.equal(wallet.exports.estimate("9.94").due,"¥0.01");
  assert.ok(!(await buyer(preview(2,1))).key);
  assert.ok(!(await buyer({action:"preview",lines:[{id,qty:2}]})).key);
  assert.equal(http.length,0);
  const {key,bill}=await buyer(basket);
  assert.deepEqual([bill.original,bill.subtotal,bill.discounts[0].saved,bill.due],[1400,994,993,1]);
  const results=await Promise.all([buyer(submit(key)),buyer(submit(key))]);
  assert.equal(results.filter(r=>r.launch).length,1);
  assert.equal(calls.length,1);
  assert.equal(calls[0].action,"prepay");
  assert.deepEqual(calls[0].body.amount,{total:1,currency:"CNY"});
  mock.state="SUCCESS";
  options.enabled=false;
  const {relay,path}=await import("./checkout_p5_notice.mjs");
  const notify=notification(docs("order")[0].out_trade_no,receive,relay);
  const paid={amount:{total:1,payer_total:1,currency:"CNY",payer_currency:"CNY"}};
  assert.equal((await notify(paid,true,path)).status,500);
  assert.equal((await notify({},false,path)).status,500);
  assert.equal((await tick()).checked,0);
  assert.equal((await notify(paid,false,path)).status,204);
  assert.equal(docs("order")[0].status,"pending");
  assert.equal((await tick()).checked,1);
  assert.equal((await notify(paid,false,path)).status,204);
  assert.equal((await tick()).checked,0);
  const {order}=await buyer(resolve(key));
  assert.equal(order.receipt.amount,1);
  const pick={action:"confirmPickup",orderId:order.id};
  assert.ok((await shop(pick)).denied);
  if(campaignId===2){
    options.pickup=true;
    assert.equal((await shop({action:"shopOrders",offset:0})).canPickup,true);
    assert.ok((await buyer(pick)).denied);
    const first=await shop(pick);
    assert.equal(first.order.pickedUpAt,options.now);
    options.now+=1000;
    assert.equal((await shop(pick)).order.pickedUpAt,first.order.pickedUpAt);
    assert.equal((await buyer({action:"myOrders",offset:0})).orders[0].pickedUpAt,first.order.pickedUpAt);
  }
  options.refund=true;
  const refund={action:campaignId===2?"refundReturned":"refundOrder",orderId:order.id};
  if(campaignId===2)assert.ok((await shop({...refund,action:"refundOrder"})).denied);
  assert.ok((await buyer(refund)).denied);
  await Promise.all([shop(refund),shop(refund)]);
  assert.equal(http.filter(h=>h.method==="POST"&&h.url.endsWith("/refunds")).length,1);
  assert.deepEqual(mock.post.amount,{total:1,refund:1,currency:"CNY"});
  assert.equal(docs("wallet")[0][0].status,"available");
  options.enabled=true;
  assert.ok((await buyer(basket)).denied);
  assert.equal(calls.filter(c=>c.action==="prepay").length,1);
  assert.equal(docs("order").length,1);
});

test("商城一分联调：双角色、一次建单、交货后退款返券不恢复额度、账单相符",async()=>{
  const table="checkout_p5_cart_centmall01";
  const {open,docs,options,mock,calls,http}=await backendFixture({amount:1},undefined,true,table);
  const [seed]=docs("wallet")[0].splice(0);
  const cfg={collection:table,maxDue:1,shopOwner:owner("second"),returnValidCoupons:true,
    ticketCampaign:{id:7,terms:seed.terms}};
  assert.throws(()=>open("shopper",{...cfg,maxDue:2}));
  const buyer=open("shopper",cfg),shop=open("second",cfg);
  assert.ok((await shop({action:"startTickets",campaignId:7})).ok);
  const claim={action:"claimTicket",campaignId:7};
  assert.ok((await shop(claim)).denied);
  assert.equal((await buyer(claim)).message,"领取成功");
  const stale=await buyer(preview(1));
  assert.equal(stale.bill.due,1);
  const {key,bill}=await buyer(preview(2));
  assert.equal(bill.due,1);
  const results=await Promise.all([buyer(submit(key)),buyer(submit(key))]);
  assert.equal(results.filter(r=>r.launch).length,1);
  assert.equal(calls.filter(c=>c.action==="prepay").length,1);
  mock.state="SUCCESS";
  const {order}=await buyer(resolve(key));
  assert.equal(order.receipt.amount,1);
  const orderId=order.id;
  options.pickup=options.refund=true;
  await shop({action:"confirmPickup",orderId});
  assert.ok(docs("order")[0].pickup);
  const back={action:"refundReturned",orderId};
  await Promise.all([shop(back),shop(back)]);
  assert.equal(http.filter(h=>h.method==="POST"&&h.url.endsWith("/refunds")).length,1);
  assert.equal(docs("wallet")[0][0].status,"available");
  assert.ok((await open("shopper",cfg)(preview(2))).denied);
  assert.ok((await buyer(submit(stale.key))).denied);
  assert.equal(calls.filter(c=>c.action==="prepay").length,1);
  assert.equal(docs("order").length,1);
  const [o]=docs("order");
  const bills=[tradeBill(o,false,{应结订单金额:"0.01",订单金额:"0.01",手续费:"0.00"}),
    tradeBill(o,true,{退款金额:"0.01",申请退款金额:"0.01",手续费:"0.00"})];
  assert.deepEqual(reconcileCartBills({appid,mchid,orders:[o],bills}),{ok:true,paidFen:1,refundedFen:1});
});

test("暂停新单：旧报价失效，顾客不能恢复，原单仍可确认、提货和退款",async()=>{
  const f=await afterSale();
  const {shop,buyer,options,pay,pickup,docs}=f;
  const stale=await buyer(preview(2,1));
  assert.ok(stale.key);
  const pause={action:"pauseCheckout",version:0};
  assert.ok((await buyer(pause)).denied);
  assert.equal((await shop(pause)).checkout.paused,true);
  assert.ok((await buyer(submit(stale.key))).abandoned);
  assert.equal(docs("order").length,1);
  await pay();
  await shop(pickup);
  options.refund=true;
  await shop({action:"refundReturned",orderId:f.ref});
  assert.equal((await buyer({action:"myOrders",offset:0})).orders[0].status,"refunded");
  assert.ok((await shop({action:"resumeCheckout",version:0})).denied);
  assert.equal((await buyer(preview())).paused,true);
  assert.equal((await shop({action:"resumeCheckout",version:1})).checkout.paused,false);
  assert.ok((await buyer(preview())).key);
});

test("门店订单页只提醒新增已付订单，离开停止刷新",async()=>{
  const {shop,pay}=await afterSale();
  const src=await readFile(new URL("checkout_p5_center.js",import.meta.url),"utf8");
  let page,timer;
  const notices=[];
  new Function("Page","wx","require","setTimeout","clearTimeout",src)(p=>page=p,
    {showToast:msg=>notices.push(msg.title)},k=>k==="../cart_service"?
      (action,fields)=>shop({action,...fields}):{receipt:()=>({items:[],discounts:[],due:"¥88.00"})},
    fn=>{timer=fn;return 1;},()=>{timer=null;});
  page.setData=d=>Object.assign(page.data,d);
  page.data.shop=true;
  await page.onShow();
  await pay();
  await timer();
  await timer();
  assert.deepEqual(notices,["新收款 ¥88.00"]);
  page.onHide();
  assert.equal(timer,null);
});

async function afterSale(){
  const f=await backendFixture();
  const policy={shopOwner:owner("second"),returnValidCoupons:true};
  const shop=f.open("second",policy),buyer=f.open("shopper",policy);
  const refund={action:"refundOrder",orderId:f.ref},pickup={action:"confirmPickup",orderId:f.ref};
  const pay=async()=>{f.mock.state="SUCCESS";assert.equal((await buyer(resolve(f.key))).order.status,"paid");};
  f.options.pickup=true;
  return {...f,shop,buyer,refund,pickup,pay};
}

function tradeBill(o,refund=false,patch={},copies=1){
  const date=refund?"2026-12-23":"2026-12-22";
  const paid=refund?"0.00":"88.00",back=refund?"88.00":"0.00";
  const row={交易时间:date+" 09:30:00",公众账号ID:appid,商户号:mchid,特约商户号:"0",
    微信订单号:o.transaction_id,商户订单号:o.out_trade_no,用户标识:"not-for-output",
    交易类型:"JSAPI",交易状态:refund?"REFUND":"SUCCESS",货币种类:"CNY",应结订单金额:paid,
    代金券金额:"0.00",微信退款单号:refund?o.refund.refund_id:"0",
    商户退款单号:refund?o.refund.out_refund_no:"0",退款金额:back,充值券退款金额:"0.00",
    退款类型:refund?"ORIGINAL":"",退款状态:refund?"SUCCESS":"",手续费:refund?"-0.53":"0.53",
    订单金额:paid,申请退款金额:back,...patch};
  const summary={总交易单数:copies};
  for(const [field,total] of [["应结订单金额","应结订单总金额"],["退款金额","退款总金额"],
    ["充值券退款金额","充值券退款总金额"],["手续费","手续费总金额"],["订单金额","订单总金额"],
    ["申请退款金额","申请退款总金额"]])summary[total]=(Number(row[field])*copies).toFixed(2);
  const data=obj=>Object.values(obj).map(v=>"`"+v).join(",");
  return {date,text:"\uFEFF"+[Object.keys(row).join(","),...Array(copies).fill(data(row)),
    Object.keys(summary).join(","),data(summary),""].join("\r\n")};
}

test("交易账单：按券后实付与跨日原路退款分别核对，不写订单或券",async()=>{
  const {pay,docs,options,shop,refund,state}=await afterSale();
  await pay();
  const payment=tradeBill(docs("order")[0]);
  const audit=bills=>reconcileCartBills({appid,mchid,orders:docs("order"),bills});
  assert.deepEqual(audit([payment]),{ok:true,paidFen:8800,refundedFen:0});
  const precise={...payment,text:payment.text.replaceAll("0.53","0.52801")};
  assert.deepEqual(audit([precise]),{ok:true,paidFen:8800,refundedFen:0});
  assert.throws(()=>audit([{...precise,text:precise.text.replace("0.52801","0.52802")}]),/账单/);
  assert.throws(()=>audit([{...precise,text:precise.text.replace("88.00","88.00000")}]),/账单/);
  options.refund=true;
  await shop(refund);
  const snapshot=structuredClone(state.docs),o=docs("order")[0],back=tradeBill(o,true);
  assert.deepEqual(audit([back,payment]),{ok:true,paidFen:8800,refundedFen:8800});
  const early={date:"2026-12-21",text:back.text.replace(back.date,"2026-12-21")};
  assert.equal(audit([payment,early]).issues[0].reason,"退款早于支付");
  assert.equal(audit([back]).issues[0].reason,"缺支付明细");
  assert.match(audit([payment]).issues[0].reason,/缺退款/);
  for(const patch of [{退款状态:"PROCESSING"},{退款状态:"FAIL"},{退款类型:"BALANCE"},
    {商户退款单号:"other"},{微信退款单号:"other"},{申请退款金额:"98.00"},{退款金额:"87.99"}]){
    const report=audit([payment,tradeBill(o,true,patch)]);
    assert.equal(report.ok,false);
    assert.equal(report.refundedFen,undefined);
  }
  assert.deepEqual(state.docs,snapshot);
});

test("交易账单：重复、错单、错金额、非本店和损坏文件不能通过，不泄露完整标识",async()=>{
  const {pay,docs}=await afterSale();
  await pay();
  const orders=docs("order"),o=orders[0],payment=tradeBill(o);
  const audit=(...bills)=>reconcileCartBills({appid,mchid,orders,bills});
  for(const patch of [{微信订单号:"wrong"},{商户订单号:"a".repeat(32)},{公众账号ID:"another"},
    {订单金额:"98.00"},{货币种类:"USD"},{交易状态:"REVOKED"}]){
    const report=audit(tradeBill(o,false,patch));
    assert.equal(report.ok,false);
    assert.ok(!JSON.stringify(report).includes(o.out_trade_no));
    assert.ok(!JSON.stringify(report).includes("not-for-output"));
  }
  assert.equal(audit(tradeBill(o,false,{},2)).issues[0].reason,"重复流水");
  assert.throws(()=>audit(payment,payment),/账单/);
  for(const bad of [tradeBill(o,false,{商户号:"other"}),{...payment,date:"2026-12-24"},
    {...payment,text:payment.text.replace("88.00","88.01")},tradeBill(o,false,{订单金额:"88.001"}),
    {...payment,text:payment.text.split("\r\n").slice(0,2).join("\n")}]){
    assert.throws(()=>audit(bad),/账单/);
  }
});

test("店主整单退款：凭据、身份和开关均必需；并发只退折后实付，券能复用且旧单仍可查",async()=>{
  const {open,shop,buyer,refund,pickup,pay,options,mock,http,docs}=await afterSale();
  options.refund=true;
  assert.ok((await shop(refund)).denied);
  await pay();
  options.refund=false;
  assert.ok((await shop(refund)).denied);
  options.refund=true;
  assert.ok((await open("second",{shopOwner:owner("second")})(refund)).denied);
  assert.ok((await buyer(refund)).denied);
  assert.ok((await shop({...refund,amount:9800})).denied);
  assert.ok((await shop({...refund,action:"refundReturned"})).denied);
  const evidence=structuredClone(docs("order")[0].confirmation);
  docs("order")[0].confirmation=null;
  assert.ok((await shop(refund)).denied);
  docs("order")[0].confirmation=evidence;
  assert.equal((await shop({action:"shopOrders",offset:0})).canRefund,true);
  const results=await Promise.all([shop(refund),shop(refund)]);
  const r=results.find(x=>x.order)?.order;
  assert.equal(r?.status,"refunded");
  assert.deepEqual(r.refund,{confirmedAt:at,returned:1,expired:0});
  const ref=docs("order")[0].refund.out_refund_no;
  assert.deepEqual(mock.post,{out_refund_no:ref,transaction_id:mock.transaction,
    amount:{total:8800,refund:8800,currency:"CNY"}});
  assert.deepEqual(http.filter(x=>x.url.includes("/refund/")).map(x=>x.method),["POST","GET"]);
  assert.ok(http.at(-1).url.endsWith("/"+ref));
  assert.ok((await shop(refund)).denied);
  assert.ok((await shop(pickup)).denied);
  assert.equal(docs("refund").length,1);
  assert.equal(docs("wallet")[0][0].status,"available");
  const q=await buyer(preview());
  assert.equal(q.bill.due,8800);
  await buyer(submit(q.key));
  assert.equal(docs("wallet")[0][0].status,"held");
  const list=await buyer({action:"myOrders",offset:0});
  assert.equal(list.orders.find(o=>o.id===refund.orderId).refund.returned,1);
  assert.doesNotMatch(JSON.stringify(list),/out_refund_no|transaction_id|individual-ticket|refund-1/);
});

test("自提上报只随首次店主交货，付款人错配不发，丢回执不再发送",async()=>{
  for(const mode of ["ok","wrong","lost","disabled"]){
    const {open,options,pickup,pay,mock,docs,buyer}=await afterSale();
    const log=[];
    options.shipping={appid,env,mchid,enabled:()=>mode!=="disabled",async post(path,body){
      log.push({path,body});
      if(mode==="lost")throw Error("lost");
      return {errcode:0};
    }};
    const shop=open("second",{shopOwner:owner("second")});
    assert.ok((await shop(pickup)).denied);
    await pay();
    assert.equal(log.length,0);
    if(mode==="wrong")mock.payer="second";
    await Promise.all([shop(pickup),shop(pickup)]);
    const {order}=await shop(pickup);
    assert.equal(order.pickedUpAt,at);
    assert.equal(order.report,mode==="ok"?"reported":mode==="disabled"?undefined:"review");
    assert.equal(log.length,["ok","lost"].includes(mode)?1:0);
    if(log.length){
      const {path,body}=log[0];
      assert.equal(path,"/wxa/sec/order/upload_shipping_info");
      assert.equal(body.payer.openid,"shopper");
      assert.equal(body.logistics_type,4);
      assert.equal(body.order_key.transaction_id,mock.transaction);
      assert.match(body.shipping_list[0].item_desc,/猫粮/);
    }
    assert.doesNotMatch(JSON.stringify(docs("order")),/shopper/);
    assert.equal((await buyer({action:"myOrders",offset:0})).orders[0].report,undefined);
  }
});

test("店主同时点交货和未提货退款只能成功一项；拒绝过期页面上的另一项操作",async()=>{
  for(const first of ["pickup","refund"]){
    const {shop,pickup,refund,pay,options,docs}=await afterSale();
    options.refund=true;
    await pay();
    const results=await Promise.all((first==="pickup"?[pickup,refund]:[refund,pickup]).map(e=>shop(e)));
    assert.equal(results.filter(r=>r.denied).length,1);
    const [o]=docs("order");
    assert.notEqual(!!o.pickup,!!o.refund);
    assert.ok((await shop(o.pickup?refund:pickup)).denied);
  }
});

test("已提货须另行确认退货；受理不是成功，过期券不补发，停收后仍可补查",async()=>{
  const {shop,refund,pickup,pay,options,mock,docs,http}=await afterSale();
  await pay();
  options.refund=true;
  await shop(pickup);
  assert.ok((await shop(refund)).denied);
  mock.refundState="PROCESSING";
  const r=await shop({...refund,action:"refundReturned"});
  assert.equal(r.order.status,"refunding");
  assert.equal(r.order.pickedUpAt,at);
  assert.equal(docs("wallet")[0][0].status,"redeemed");
  options.refund=false;
  options.now+=3600000;
  mock.refundState="SUCCESS";
  await Promise.all([shop.timer(timerEvent),shop.timer(timerEvent)]);
  assert.equal(http.filter(x=>x.url.includes("/refund/")).length,3);
  const [o]=(await shop({action:"shopOrders",offset:0})).orders;
  assert.equal(o.status,"refunded");
  assert.equal(o.pickedUpAt,at);
  assert.equal(o.refund.expired,1);
  assert.equal(docs("wallet")[0][0].status,"redeemed");
});

test("提交丢回执、查退错签和返券事务失败后只查原单，不重新申请",async()=>{
  const {shop,refund,pay,options,mock,docs,http}=await afterSale();
  await pay();
  options.refund=true;
  mock.lostSubmit=mock.tamperRefund=true;
  assert.equal((await shop(refund)).order.status,"refunding");
  assert.ok((await shop(refund)).denied);
  mock.tamperRefund=false;
  options.failWrite=3;
  options.now+=61000;
  assert.equal((await shop.timer(timerEvent)).failed,1);
  assert.equal(docs("wallet")[0][0].status,"redeemed");
  assert.equal(docs("refund").length,0);
  options.failWrite=0;
  options.now+=61000;
  assert.equal((await shop.timer(timerEvent)).checked,1);
  assert.equal(docs("wallet")[0][0].status,"available");
  assert.equal(http.filter(x=>x.url.includes("/refund/")&&x.method==="POST").length,1);
});

test("原路、微信退款号或金额错配以及异常终态均停止自动处理，不返券",async()=>{
  for(const patch of [{channel:"OTHER"},{refund_id:"different"},{amount:{total:9800}},{status:"ABNORMAL"}]){
    const {shop,refund,pay,options,mock,docs}=await afterSale();
    await pay();
    options.refund=true;
    mock.refundOverride=patch;
    assert.equal((await shop(refund)).order.status,"review");
    assert.ok((await shop(refund)).denied);
    assert.equal(docs("order")[0].next,null);
    assert.equal(docs("wallet")[0][0].status,"redeemed");
  }
});

test("顾客专用通知：先落库再应答；重复、重启及并发定时器只查一次，无手机也核销",async()=>{
  const {call,open,docs,invoke,key,options,mock,http,result}=await backendFixture();
  assert.equal(result.launch.package,"prepay_id=offline-session");
  assert.deepEqual(await call.timer(timerEvent),{checked:0,attention:0,failed:0});
  options.failWrite=1;
  assert.equal((await invoke()).status,500);
  assert.equal(docs("order")[0].notifiedTransaction,undefined);
  options.failWrite=0;
  assert.equal((await invoke()).status,204);
  assert.equal((await invoke()).status,204);
  assert.equal(docs("wallet")[0][0].status,"held");
  assert.equal(http.length,1);
  mock.enabled=options.enabled=false;
  mock.state="SUCCESS";
  const runs=await Promise.all([call.timer(timerEvent),open().timer(timerEvent)]);
  assert.equal(runs[0].checked+runs[1].checked,1);
  assert.equal(docs("wallet")[0][0].status,"redeemed");
  assert.equal((await open()(resolve(key))).order.status,"paid");
  assert.equal((await invoke()).status,204);
  assert.equal((await call.timer(timerEvent)).checked,0);
  assert.deepEqual(http.map(r=>r.method),["POST","GET"]);
});

test("私有支付适配：改价请求不出网，错签、错人、错金额、错误通知路径和假定时器无效",async()=>{
  const changed=await backendFixture({changeAmount:true});
  assert.equal(changed.http.length,0);
  assert.equal(changed.result.launch,undefined);
  const {call,docs,invoke,http}=await backendFixture();
  assert.equal((await invoke({},true)).status,500);
  for(const patch of [{payer:{openid:"second"}},{amount:{total:1}},{mchid:"other"},{trade_type:"NATIVE"}])
    assert.equal((await invoke(patch)).status,500);
  assert.equal((await invoke({},false,"/p5/wechat/notify")).status,404);
  assert.equal(docs("order")[0].next,at+10000);
  assert.deepEqual(await call.timer({...timerEvent,TriggerName:"other"}),{denied:true});
  assert.deepEqual(await call(timerEvent),{denied:true});
  assert.deepEqual(await call.notice({_action:"prepay"}),{code:"FAIL"});
  assert.equal(http.length,1);
});

test("没有通知也能到期关单，关单后主动查实才放券；收到成功通知后不能按未付关单",async()=>{
  for(const notified of [false,true]){
    const {call,invoke,options,mock,docs,calls}=await backendFixture();
    options.now+=900000;
    if(notified)assert.equal((await invoke()).status,204);
    mock.onClose=()=>{mock.state="CLOSED";};
    assert.equal((await call.timer(timerEvent)).checked,1);
    if(notified){
      assert.deepEqual(calls.map(c=>c.action),["prepay","query"]);
      assert.equal(docs("wallet")[0][0].status,"held");
      options.now+=60000;
      mock.state="SUCCESS";
      mock.transaction="different";
      assert.equal((await call.timer(timerEvent)).attention,1);
      assert.equal(docs("transaction").length,0);
    }else{
      assert.deepEqual(calls.map(c=>c.action),["prepay","query","close","query"]);
      assert.equal(docs("wallet")[0][0].status,"available");
    }
  }
});

test("长时间离线停止定时重试并保留锁券；迟到的首份通知可恢复，重复通知不重置计数",async()=>{
  const {call,invoke,docs,options,mock,calls,key}=await backendFixture();
  options.now+=10000;
  mock.fail="query";
  for(let i=0;i<24;i++){
    assert.equal((await call.timer(timerEvent)).checked,1);
    options.now+=60000;
  }
  assert.equal((await call.timer(timerEvent)).attention,1);
  assert.equal(docs("order")[0].next,null);
  assert.equal((await call(resolve(key))).order.status,"review");
  assert.equal((await call.timer(timerEvent)).checked,0);
  assert.equal(docs("wallet")[0][0].status,"held");
  assert.equal((await invoke()).status,204);
  assert.equal((await call.timer(timerEvent)).checked,1);
  assert.equal((await invoke()).status,204);
  assert.equal(docs("order")[0].attempts,1);
  assert.equal((await call.timer(timerEvent)).checked,0);
  options.now+=60000;
  mock.fail=null;
  mock.state="SUCCESS";
  assert.equal((await call.timer(timerEvent)).checked,1);
  assert.equal((await call(resolve(key))).order.status,"paid");
  assert.equal(docs("wallet")[0][0].status,"redeemed");
  assert.equal(calls.filter(c=>c.action==="prepay").length,1);
});

test("临近到期的未付单按原截止时间再查，关单丢回执不放券，查实后只释放一次",async()=>{
  const {call,options,docs,mock,calls,open}=await backendFixture();
  const {until}=docs("order")[0];
  options.now=until-2000;
  await call.timer(timerEvent);
  assert.equal(docs("order")[0].next,until);
  assert.equal(calls.filter(c=>c.action==="close").length,0);
  options.enabled=false;
  options.now=until;
  mock.fail="close";
  await Promise.all([call.timer(timerEvent),open().timer(timerEvent)]);
  assert.equal(calls.filter(c=>c.action==="close").length,1);
  assert.equal(docs("wallet")[0][0].status,"held");
  options.now+=60000;
  mock.state="CLOSED";
  await call.timer(timerEvent);
  const closed=(await call({action:"myOrders",offset:0})).orders[0];
  assert.equal(closed.status,"closed");
  assert.equal(closed.releasedCount,1);
  assert.equal(docs("wallet")[0][0].status,"available");
  assert.equal((await call.timer(timerEvent)).checked,0);
  options.enabled=true;
  const next=await call(preview());
  assert.equal(next.bill.due,8800);
  const later=await call(submit(next.key));
  assert.notEqual(later.order.id,closed.id);
  assert.equal(docs("wallet")[0][0].orderId,later.order.id);
  const history=await call({action:"myOrders",offset:0});
  assert.equal(history.orders.find(o=>o.id===closed.id).releasedCount,1);
  assert.equal(docs("wallet")[0][0].status,"held");
});

test("自动补查耗尽后仅店主能限频核对原单，既不重启自动重试也不重新收款",async()=>{
  const {shop,buyer,docs,mock,calls,options,ref}=await afterSale();
  const recheck={action:"recheckPayment",orderId:ref};
  const list=async()=>(await shop({action:"shopOrders",offset:0})).orders[0];
  assert.ok((await shop(recheck)).denied);
  options.now+=1800000;
  Object.assign(docs("order")[0],{attempts:24,needsAttention:true,next:null});
  assert.equal((await list()).recheck,"ready");
  assert.equal((await buyer({action:"myOrders",offset:0})).orders[0].recheck,undefined);
  assert.ok((await buyer(recheck)).denied);
  options.enabled=false;
  mock.fail="query";
  const replies=await Promise.all([shop(recheck),shop(recheck)]);
  assert.equal(replies.filter(r=>r.order?.recheck==="waiting").length,1);
  assert.equal(calls.filter(c=>c.action==="query").length,1);
  assert.equal(docs("wallet")[0][0].status,"held");
  options.now+=60000;
  assert.equal((await shop.timer(timerEvent)).checked,0);
  assert.equal(calls.filter(c=>c.action==="query").length,1);
  mock.fail=null;
  mock.onClose=()=>{mock.state="SUCCESS";};
  const paid=(await shop(recheck)).order;
  assert.equal(paid.status,"paid");
  assert.equal(paid.createdAt,at);
  assert.equal(docs("transaction").length,1);
  assert.equal(docs("wallet")[0][0].status,"redeemed");
  assert.ok((await shop(recheck)).denied);
  assert.equal(calls.filter(c=>c.action==="prepay").length,1);
});

test("超时后原券已过期不延长，交易矛盾或锁券损坏不能靠店主补查放行",async()=>{
  for(const variant of ["expired","broken","conflict"]){
    const {buyer,shop,docs,options,mock,calls,ref}=await afterSale();
    const order=docs("order")[0],ticket=docs("wallet")[0][0];
    const deadline=ticket.terms.useEnd;
    options.now=deadline;
    Object.assign(order,{attempts:24,needsAttention:true,next:null});
    if(variant==="broken")ticket.orderId="0".repeat(32);
    if(variant==="conflict")order.review=true;
    mock.state="CLOSED";
    const result=await shop({action:"recheckPayment",orderId:ref});
    if(variant==="expired"){
      assert.equal(result.order.status,"closed");
      assert.equal(docs("wallet")[0][0].terms.useEnd,deadline);
      assert.equal((await buyer(preview())).bill.due,9800);
    }else{
      assert.ok(result.denied);
      assert.equal(calls.length,1);
      assert.equal(docs("wallet")[0][0].status,"held");
    }
  }
});

test("已关单后收到支付通知只标记复核，不重扣已释放的券",async()=>{
  const {call,invoke,docs,options,mock,key}=await backendFixture();
  mock.state="CLOSED";
  options.now+=900000;
  await call.timer(timerEvent);
  assert.equal((await call(resolve(key))).order.status,"closed");
  assert.equal((await invoke()).status,500);
  assert.equal((await call(resolve(key))).order.status,"review");
  assert.equal(docs("wallet")[0][0].status,"available");
  assert.equal(docs("transaction").length,0);
});

// Pass the name printed by checkout_p5_cart_bundle.mjs to also exercise the
// exact four generated directories. Normal test runs never write artifacts.
async function entries(){
  const files=await cartBundle();
  const manifest=JSON.parse(files.get("manifest.json"));
  assert.equal(manifest.deployable,false);
  assert.equal(manifest.ordersEnabled,false);
  assert.equal(manifest.triggerEnabled,false);
  for(const name of files.keys()){
    if(!name.startsWith("private/"))
      assert.doesNotMatch(name,/cart_backend|wechat\.mjs|cart_pay|cart_order|refund|restricted/);
  }
  assert.deepEqual([...files.keys()].filter(n=>n.startsWith("relay/")).sort(),
    ["relay/checkout_p5_cart_relay.mjs","relay/checkout_p5_notice.mjs","relay/index.mjs"]);
  const folder=process.argv[2];
  if(!folder)return {order:orderEntry,timer:timerEntry,private:host=>privateEntry(host,cartBackend(host)),
    relay:({forward})=>req=>cartNoticeRelay(req,forward)};
  assert.match(folder,/^checkout_p5_cart_bundle_[a-zA-Z0-9_-]{6}$/);
  const root=new URL("../../outputs/"+folder+"/",import.meta.url);
  for(const [name,body] of files)assert.ok(await readFile(new URL(name,root),"utf8")===body,name);
  const result={wx:{}};
  for(const role of manifest.roles){
    const entry=await import(new URL(role+"/index.mjs",root));
    result[role]=entry.bind;
    result.wx[role]=entry.bindWx;
  }
  return result;
}

test("顾客购物车接微信云函数：平台附加字段、requestID、补查和重新进入只核销原单",async()=>{
  const roles=await entries();
  const bind=(role,host)=>roles.wx?roles.wx[role](host):wxEntry(role,roles[role],host);
  let tick;
  const connect=host=>{
    const {policy,cloud,now,triggerName}=host;
    const shared={policy,now,triggerName,runtimeEnv:env,privateName:"checkoutP5CartPrivate"};
    const backendCloud={...cloud,getWXContext:()=>({})};
    const internal=bind("private",{...host,...shared,cloud:backendCloud});
    const callFunction=async({name,data})=>{
      assert.equal(name,shared.privateName);
      assert.deepEqual(Object.keys(data),["cartRequest"]);
      assert.equal(data.cartRequest.input?.metadata,undefined);
      return {requestID:"offline",result:await internal({...structuredClone(data),envName:env,userInfo:{}})};
    };
    tick=bind("timer",{...shared,cloud:{...backendCloud,callFunction}});
    const order=bind("order",{...shared,cloud:{...cloud,callFunction}});
    return {customer:(event,context)=>order({metadata:{platform:true},userInfo:{},...event},context)};
  };
  const {open,docs,mock,calls,options}=await backendFixture({},connect,true);
  assert.ok((await open("unknown")(preview())).denied);
  for(const extra of [{envName:"other"},{due:1},{_action:"cart_timer"},{openid:"shopper"},{grant:"x"}])
    assert.ok((await open()({...preview(),...extra})).denied);
  assert.equal(calls.length,0);
  const {device,events}=phones(open,p=>p.success());
  const page=device(true);
  await page.checkout();
  assert.equal(events.launches,1);
  assert.equal(docs("wallet")[0][0].status,"held");
  assert.equal(page.app.lines[sku(1)],2);
  const next=device(false);
  await next.checkout();
  assert.equal(docs("order").length,1);
  mock.state="SUCCESS";
  options.now+=61000;
  assert.equal((await tick(timerEvent)).checked,1);
  await page.restoreCheckout();
  assert.deepEqual(page.app.lines,{});
  assert.equal(docs("wallet")[0][0].status,"redeemed");
  assert.equal(docs("transaction").length,1);
  assert.equal(calls.filter(c=>c.action==="prepay").length,1);
  assert.equal(events.launches,1);
  assert.equal((await open()({action:"myOrders",offset:0})).orders[0].status,"paid");
  assert.ok((await open()({action:"shopOrders",offset:0})).denied);
  const manager=open("second",{shopOwner:owner("second"),returnValidCoupons:true});
  options.pickup=true;
  const list=await manager({action:"shopOrders",offset:0});
  assert.equal(list.canPickup,true);
  const pickup={action:"confirmPickup",orderId:list.orders[0].id};
  assert.ok((await manager({...pickup,owner:owner("second")})).denied);
  assert.equal((await manager(pickup)).order.pickedUpAt,options.now);
  assert.equal((await open()({action:"myOrders",offset:0})).orders[0].pickedUpAt,options.now);
  options.refund=true;
  const refund={action:"refundReturned",orderId:pickup.orderId};
  assert.ok((await manager({...refund,amount:1})).denied);
  assert.ok((await manager({...refund,out_refund_no:"other"})).denied);
  assert.ok((await open()(refund)).denied);
  assert.equal((await manager(refund)).order.status,"refunded");
  const receipt=(await open()({action:"myOrders",offset:0})).orders[0];
  assert.equal(receipt.refund.returned,1);
  assert.equal(receipt.pickedUpAt,options.now);
});

test("四个独立入口：真机格式请求、重复提交、通知催查、停收后定时补查及原单恢复",async()=>{
  const roles=await entries();
  const packets=[];
  let internal;
  function bind(host){
    internal=roles.private(host);
    const forward=async data=>{
      packets.push(data);
      return {requestId:"offline",statusCode:200,result:JSON.stringify(await internal(
        JSON.parse(JSON.stringify({...data,envName:env}))))};
    };
    const {cloud,policy,now,triggerName}=host;
    return {customer:roles.order({cloud,policy,now,forward}),
      timer:roles.timer({cloud,policy,now,triggerName,forward}),notice:internal};
  }
  bind.relay=(req,forward)=>roles.relay({forward})(req);
  const {call,key,invoke,result,http,docs,options,mock,state}=await backendFixture({},bind);
  assert.equal(result.launch.package,"prepay_id=offline-session");
  assert.equal(result.order.bill.due,8800);
  assert.equal(packets.length,2);
  assert.equal(Object.hasOwn(packets[0],"openid"),false);
  assert.deepEqual(await internal(packets[1]),{denied:true});
  assert.deepEqual(await call(timerEvent),{denied:true});
  assert.deepEqual(await call.timer({...timerEvent,TriggerName:"other"}),{denied:true});
  assert.deepEqual(await call({_action:"cart_notice"}),{denied:true});
  assert.deepEqual(await call(preview(),"second"),{denied:true});
  assert.equal(packets.length,2);
  assert.equal((await call(submit(key))).launch,undefined);
  assert.equal((await invoke()).status,204);
  assert.equal((await invoke()).status,204);
  assert.equal(docs("wallet")[0][0].status,"held");
  mock.enabled=options.enabled=false;
  mock.state="SUCCESS";
  assert.equal((await call.timer(timerEvent)).checked,1);
  assert.equal((await call.timer(timerEvent)).checked,0);
  assert.equal((await call(resolve(key))).order.status,"paid");
  assert.equal(docs("transaction").length,1);
  assert.equal(docs("wallet")[0][0].status,"redeemed");
  assert.deepEqual(http.map(r=>r.method),["POST","GET"]);
  const saved=JSON.stringify([...state.docs.values()]);
  assert.ok(!saved.includes("shopper")&&packets.every(p=>!saved.includes(p.grant)));
});

test("私有入口只消费一次对应请求，过期、跨人、改内容、伪造定时器和转交丢失均不放行",async()=>{
  const roles=await entries();
  let internal,held,forwarded;
  function bind(host){
    internal=roles.private(host);
    const forward=async data=>{
      if(held){
        forwarded=data;
        throw Error("offline");
      }
      return {requestId:"offline",result:await internal(data)};
    };
    const {cloud,policy,now}=host;
    return {customer:roles.order({cloud,policy,now,forward})};
  }
  const {call,options,http}=await backendFixture({},bind);
  held=true;
  assert.deepEqual(await call(preview(2)),{unavailable:true});
  assert.deepEqual(await internal({...forwarded,owner:owner("second")}),{denied:true});
  assert.deepEqual(await internal({...forwarded,input:preview(2,3)}),{denied:true});
  assert.deepEqual(await internal({...forwarded,envName:"other"}),{denied:true});
  assert.deepEqual(await internal({_action:"cart_timer",triggerName:"cart-only",grant:forwarded.grant}),{denied:true});
  assert.deepEqual(await internal({...forwarded,input:{action:"refund",key:"a".repeat(32)}}),{denied:true});
  const replies=await Promise.all([internal(forwarded),internal(forwarded)]);
  assert.equal(replies.filter(r=>r.key).length,1);
  assert.equal(replies.filter(r=>r.denied).length,1);
  assert.deepEqual(await call(preview(2)),{unavailable:true});
  options.now+=6000;
  assert.deepEqual(await internal(forwarded),{denied:true});
  assert.equal(http.length,1);
});
test("驾驶舱预检：拒绝验收来源，已付去重，退款改原行，缺凭证停止",async()=>{
  const {planDashboard}=await import("./checkout_p5_dashboard.mjs");
  const {pay,shop,refund,state,options}=await afterSale();
  const plan=(existing=[],collection="checkout_p5_cart_store01",documents=[...state.docs.values()])=>
    planDashboard({collection,appid,mchid,documents,existing});
  assert.deepEqual(plan(),[]);
  await pay();
  assert.throws(()=>plan([],"checkout_p5_cart_centmall01"));
  const [sale]=plan();
  assert.equal(sale.row.paidFen,8800);
  assert.equal(sale.row.discountFen,1000);
  assert.equal(sale.action,"insert");
  assert.deepEqual(plan([sale.row]),[]);
  options.refund=true;
  await shop(refund);
  const [back]=plan([sale.row]);
  assert.equal(back.action,"update");
  assert.equal(back.row.refundedFen,8800);
  assert.deepEqual(plan([back.row]),[]);
  assert.throws(()=>plan([],undefined,[...state.docs.values()].filter(d=>d.kind!=="refund")));
});
