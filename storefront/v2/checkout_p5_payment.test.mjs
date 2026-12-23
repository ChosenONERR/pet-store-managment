import test from "node:test";
import assert from "node:assert/strict";
import {createCipheriv,createHash,generateKeyPairSync,randomBytes,sign,verify} from "node:crypto";
import {paymentRehearsal} from "./checkout_p5_payment.mjs";

const wechat=generateKeyPairSync("rsa",{modulusLength:2048});
const merchant=generateKeyPairSync("rsa",{modulusLength:2048});
const platform={serial:"TEST_PLATFORM",publicKey:wechat.publicKey,apiV3Key:randomBytes(32)};
const start=1800000000000;
const cart=[{id:"food",qty:2}];
function signed(data,at=start) {
  const timestamp=String(Math.floor(at/1000)), nonce=randomBytes(16).toString("hex");
  const raw=Buffer.from(data===null ? "" : JSON.stringify(data));
  const message=Buffer.from([timestamp,nonce,raw.toString(),""].join("\n"));
  const signature=sign("RSA-SHA256",message,wechat.privateKey).toString("base64");
  return {status:data===null?204:200,raw,headers:{"Wechatpay-Timestamp":timestamp,
    "Wechatpay-Nonce":nonce,"Wechatpay-Serial":platform.serial,"Wechatpay-Signature":signature}};
}
function notice(data,at=start,invalidTag=false) {
  const nonce=randomBytes(6).toString("hex");
  const cipher=createCipheriv("aes-256-gcm",platform.apiV3Key,nonce);
  cipher.setAAD(Buffer.from("transaction"));
  const body=Buffer.concat([cipher.update(JSON.stringify(data)),cipher.final(),cipher.getAuthTag()]);
  if (invalidTag) body[body.length-1]^=1;
  return signed({id:"event",event_type:"TRANSACTION.SUCCESS",resource_type:"encrypt-resource",
    resource:{algorithm:"AEAD_AES_256_GCM",original_type:"transaction",nonce,
      associated_data:"transaction",ciphertext:body.toString("base64")}},at);
}

function setup() {
  let time=start;
  const item={id:"food",name:"猫粮",spec:"1.5kg",code:"9002",originalPrice:60,
    discountPrice:49,inStock:true,quantity:10};
  const terms={type:"minus",min:8000,value:1000,cap:0,limit:1,per:1,stack:true,show:true,
    start,end:start+3600000,useStart:start,useEnd:start+3600000};
  const shop={appid:"fake-app",mchid:"fake-shop",maxAge:3600000,maxDue:10000,
    grants:[{id:"ticket",openid:"buyer",terms}],
    catalog:()=>({at:start,approved:true,revision:"demo",find:id=>id===item.id?item:null})};
  const calls=[];
  const mock={enabled:true,trade:"NOTPAY"};
  function query(id,trade=mock.trade) {
    const ids={appid:shop.appid,mchid:shop.mchid,out_trade_no:id,trade_state:trade};
    if (trade!=="SUCCESS") return ids;
    return {...ids,payer:{openid:"buyer"},trade_type:"JSAPI",transaction_id:"payment-one",
      amount:{total:8800,payer_total:8800,currency:"CNY",payer_currency:"CNY"}};
  }
  function exchange(kind,body) {
    calls.push({kind,body});
    if (mock[kind]) return mock[kind](body);
    if (kind==="prepay") return signed({prepay_id:"session_one"},time);
    if (kind==="query") return signed(query(body.out_trade_no),time);
    assert.equal(kind,"close");
    return signed(null,time);
  }
  const open=snapshot=>paymentRehearsal({shop,platform,testKey:merchant.privateKey,exchange,
    enabled:()=>mock.enabled,now:()=>time,snapshot,timeoutMs:100});
  const api=open(), client=api.customer("buyer");
  const buy=()=>client.submit(client.preview(cart).key);
  return {api,client,buy,mock,query,open,calls,advance:n=>time+=n};
}

test("预支付只使用服务端核价、本人身份和固定商户，调起签名可独立校验",async()=>{
  const {api,client,calls}=setup();
  const draft=client.preview([{...cart[0],due:1,openid:"other"}]);
  const [a,b]=await Promise.all([client.submit(draft.key),client.submit(draft.key)]);
  assert.equal(b.launch,undefined);
  assert.equal(calls.length,1);
  const {body}=calls[0];
  assert.deepEqual(body.amount,{total:8800,currency:"CNY"});
  assert.equal(body.out_trade_no,a.order.id);
  assert.equal(body.payer.openid,"buyer");
  assert.equal(Date.parse(body.time_expire),a.order.until);
  const p=a.launch;
  const msg=Buffer.from(body.appid+"\n"+p.timeStamp+"\n"+p.nonceStr+"\n"+p.package+"\n");
  assert(verify("RSA-SHA256",msg,merchant.publicKey,Buffer.from(p.paySign,"base64")));
  assert.equal(a.intent,undefined);
  const other=api.customer("other");
  assert.throws(()=>other.resume(a.order.id));
  assert.throws(()=>other.check(a.order.id));
  assert.equal(other.notify,undefined);
  assert.equal(other.applyVerifiedQuery,undefined);
  assert.equal(other.recover,undefined);
  assert.equal(calls.length,1);
});

test("查到未付复用预支付标识；前端返回成功也不核销，确认到账后不再调起",async()=>{
  const {client,buy,calls,mock}=setup();
  const {order,launch}=await buy();
  const retry=await client.resume(order.id);
  assert.equal(retry.launch.package,launch.package);
  assert.notEqual(retry.launch.nonceStr,launch.nonceStr);
  assert.equal((await client.check(order.id,{errMsg:"requestPayment:ok"})).order.status,"pending");
  mock.trade="SUCCESS";
  assert.equal((await client.resume(order.id)).order.status,"paid");
  assert.equal((await client.resume(order.id)).launch,undefined);
  assert.deepEqual(calls.map(x=>x.kind),["prepay","query","query","query"]);
});

test("预支付回执丢失后先查原单；网络失败不再下单，重载后未付才可用原参数重试",async()=>{
  const {api,buy,client,mock,open,calls}=setup();
  mock.prepay=()=>{throw Error("断网")};
  const {order,launch}=await buy();
  assert.equal(launch,undefined);
  mock.query=()=>new Promise(()=>{});
  assert.equal((await client.resume(order.id)).launch,undefined);
  delete mock.query;
  delete mock.prepay;
  const fresh=open(api.checkpoint()).customer("buyer");
  assert.ok((await fresh.resume(order.id)).launch);
  assert.deepEqual(calls.map(x=>x.kind),["prepay","query","query","prepay"]);
  assert.deepEqual(calls[0].body,calls[3].body);
});

test("取消可拦截在途预支付结果；关单受理后仍须确认已关才释放券",async()=>{
  const {buy,client,mock,calls,api,advance}=setup();
  let finish;
  mock.prepay=()=>new Promise(resolve=>{finish=resolve});
  const response=buy();
  const id=calls[0].body.out_trade_no;
  client.cancel(id);
  finish(signed({prepay_id:"late"}));
  assert.equal((await response).launch,undefined);
  await client.check(id);
  assert.equal(calls.at(-1).kind,"close");
  assert.equal(client.preview(cart).bill.due,9800);
  mock.trade="CLOSED";
  advance(2000);
  await api.recover();
  assert.equal(client.status(id).status,"closed");
  assert.equal(client.preview(cart).bill.due,8800);
  assert.equal((await client.resume(id)).launch,undefined);
});

test("无回调也能重载补查，停收不影响查单，重复补查不再核销",async()=>{
  const {api,open,buy,mock,advance,calls}=setup();
  const {order}=await buy();
  mock.enabled=false;
  const restored=open(api.checkpoint());
  const buyer=restored.customer("buyer");
  assert.throws(()=>buyer.preview(cart),/暂停/);
  assert.equal((await buyer.resume(order.id)).launch,undefined);
  mock.trade="SUCCESS";
  advance(60000);
  await Promise.all([restored.recover(),restored.recover()]);
  assert.equal(buyer.status(order.id).status,"paid");
  assert.equal(restored.checkpoint().book.transactions.length,1);
  assert.equal(calls.length,3);
});

test("结算将过期时不建单、不占券；已过期的预支付不再调起",async()=>{
  const {client,api,advance,buy,calls}=setup();
  const p=client.preview(cart);
  advance(840000);
  await assert.rejects(client.submit(p.key),/重新核对/);
  assert.equal(api.checkpoint().book.occupied.length,0);
  const {order}=await buy();
  advance(900000);
  assert.equal((await client.resume(order.id)).launch,undefined);
  assert.equal(calls.at(-1).kind,"close");
});

test("通知先验签再解密，错误签名、被改写原文、过期报文、错误商户和无效密文均拒绝",async()=>{
  const {api,buy,query,calls}=setup();
  const {order}=await buy();
  const data=query(order.id,"SUCCESS");
  const good=notice(data);
  const badHeader=patch=>({...good,headers:{...good.headers,...patch}});
  for(const bad of [data,notice(data,start-301000),notice(data,start+301000),notice(data,start,true),
    {...good,raw:Buffer.concat([good.raw,Buffer.from(" ")])},
    badHeader({"Wechatpay-Serial":"another"}),badHeader({"Wechatpay-Signature":"bad"}),
    badHeader({"wechatpay-nonce":"second"}),notice({...data,mchid:"other"}),
    notice({...data,payer:{openid:"other"}}),notice({...data,amount:{...data.amount,total:1}})])
    assert.equal(api.notify(bad),false);
  await api.recover();
  assert.equal(calls.length,1);
});

test("明文转发和已验签通知都只排队查单；重复通知只核销一次",async()=>{
  const {api,buy,client,mock,query,calls}=setup();
  const {order}=await buy();
  const data=query(order.id,"SUCCESS");
  assert.equal(api.forwardedHint(data),true);
  await api.recover();
  assert.equal(client.status(order.id).status,"pending");
  const event=notice(data);
  assert.equal(api.notify(event),true);
  assert.equal(api.notify(event),true);
  assert.equal(client.status(order.id).status,"pending");
  mock.trade="SUCCESS";
  await api.recover();
  assert.equal(client.status(order.id).status,"paid");
  assert.equal(api.notify(event),true);
  await api.recover();
  assert.equal(api.checkpoint().book.transactions.length,1);
  assert.equal(calls.length,3);
});

test("伪造的下单或查单应答不能调起支付、核销或退券",async()=>{
  const {api,buy,client,mock,query}=setup();
  mock.prepay=()=>({status:200,raw:Buffer.from("{}")});
  const {order,launch}=await buy();
  assert.equal(launch,undefined);
  mock.query=()=>({...signed(query(order.id,"NOTPAY")),raw:Buffer.from(JSON.stringify(query(order.id,"SUCCESS")))});
  const retry=await client.resume(order.id);
  assert.equal(retry.order.status,"pending");
  assert.equal(retry.launch,undefined);
  assert.equal(api.checkpoint().book.occupied.length,1);
});

test("已验签到账通知与查单的关闭状态或交易号冲突，停止自动处理",async()=>{
  for(const state of ["CLOSED","SUCCESS"]) {
    const {api,buy,client,mock,query}=setup();
    const {order}=await buy();
    api.notify(notice({...query(order.id,"SUCCESS"),transaction_id:"notice-only"}));
    mock.trade=state;
    await api.recover();
    assert.equal(client.status(order.id).status,"review");
    assert.equal(api.checkpoint().book.occupied.length,1);
    assert.equal(api.checkpoint().book.transactions.length,0);
  }
});

test("顾客入口校验本次调用身份、成员名单和环境，只允许订单操作",async()=>{
  const {api,calls}=setup();
  const wx={APPID:"fake-app",OPENID:"buyer",ENV:"mock-env"};
  const policy={appid:wx.APPID,env:wx.ENV,access:"members",
    members:[createHash("sha256").update("fake-app:mock-env:buyer").digest("hex")]};
  const context={environment:{WX_OPENID:wx.OPENID,WX_APPID:wx.APPID}};
  const run=(event,p=policy,w=wx,c=context)=>api.dispatch(p,{getWXContext:()=>w},c,event);
  const preview={action:"preview",lines:cart};
  for(const response of [await run(preview,{...policy,access:"customers"}),
    await run(preview,{...policy,members:[]}),await run(preview,policy,{...wx,ENV:"other"}),
    await run(preview,policy,wx,{environment:{...context.environment,WX_OPENID:"other"}}),
    await run({...preview,openid:"buyer"}),await run({action:"notify",id:"none"}),
    await run({action:"recover",id:"none"}),await run({action:"refund",id:"none"})])
    assert.deepEqual(response,{denied:true});
  const {key}=await run(preview);
  assert.deepEqual(await run({action:"submit",key,amount:1}),{denied:true});
  assert.equal(calls.length,0);
  const response=await run({action:"submit",key});
  assert.equal(response.order.bill.due,8800);
  assert.ok(response.launch);
  assert.equal(response.intent,undefined);
});

test("结算引用只归本人：提交回执丢失，重启后只查原单，不再预支付或重复核销",async()=>{
  const {client,api,mock,calls,open}=setup();
  const {key}=client.preview(cart);
  const {order}=await client.submit(key);
  const restart=open(api.checkpoint());
  assert.throws(()=>restart.customer("other").resolve(key),/不可访问/);
  mock.enabled=false;
  mock.trade="SUCCESS";
  const buyer=restart.customer("buyer");
  const first=await buyer.resolve(key);
  assert.equal(first.order.receipt.orderId,order.id);
  assert.equal(first.order.receipt.amount,8800);
  assert.equal(first.launch,undefined);
  assert.deepEqual(await buyer.resolve(key),first);
  assert.deepEqual(calls.map(c=>c.kind),["prepay","query"]);
  assert.equal(restart.checkpoint().book.transactions.length,1);
});

test("原请求尚未建单时恢复，旧引用失效，迟到提交不能再占券或发起支付",async()=>{
  const {client,api,calls,open}=setup();
  const {key}=client.preview(cart);
  assert.deepEqual(await client.resolve(key),{abandoned:true});
  const buyer=open(api.checkpoint()).customer("buyer");
  await assert.rejects(buyer.submit(key),/撤销/);
  assert.equal(buyer.preview(cart).bill.due,8800);
  assert.deepEqual(calls,[]);
});

test("暂停新支付时迟到的预支付回执不再唤起收银台",async()=>{
  const {mock,buy}=setup();
  let finish;
  mock.prepay=()=>new Promise(resolve=>{finish=resolve});
  const pending=buy();
  mock.enabled=false;
  finish(signed({prepay_id:"late"}));
  assert.equal((await pending).launch,undefined);
});

test("已关单后收到迟到通知，再查到成功转复核；不同通知不能互相覆盖",async()=>{
  for(const closed of [true,false]){
    const {api,client,query,buy,mock}=setup();
    const {order}=await buy();
    if (closed) {
      mock.trade="CLOSED";
      await client.check(order.id);
      assert.equal(client.status(order.id).status,"closed");
    } else {
      assert(api.notify(notice({...query(order.id,"SUCCESS"),transaction_id:"different"})));
    }
    mock.trade="SUCCESS";
    assert(api.notify(notice(query(order.id,"SUCCESS"))));
    await api.recover();
    assert.equal(client.status(order.id).status,"review");
    assert.equal(api.checkpoint().book.transactions.length,0);
  }
});
