import test from "node:test";
import assert from "node:assert/strict";
import {createHash,generateKeyPairSync,sign,verify} from "node:crypto";
import {merchantRehearsal} from "./checkout_p5_merchant.mjs";

const merchant=generateKeyPairSync("rsa",{modulusLength:2048});
const pay=generateKeyPairSync("rsa",{modulusLength:2048});
const platform={serial:"test",publicKey:pay.publicKey};
const ids={appid:"fake-app",mchid:"fake-shop"};
const start=1800000000000;
function response(data,time) {
  const raw=data===null?Buffer.alloc(0):Buffer.from(JSON.stringify(data));
  const timestamp=String(Math.floor(time/1000));
  const bytes=Buffer.from(timestamp+"\ntest-nonce\n"+raw.toString()+"\n");
  return {status:data===null?204:200,raw,headers:{"Wechatpay-Timestamp":timestamp,"Wechatpay-Nonce":"test-nonce",
    "Wechatpay-Serial":platform.serial,"Wechatpay-Signature":sign("RSA-SHA256",bytes,pay.privateKey).toString("base64")}};
}
function inspect({headers,method,path,raw}) {
  const match=/^WECHATPAY2-SHA256-RSA2048 mchid="fake-shop",nonce_str="([0-9a-f]{32})",timestamp="(\d+)",serial_no="123ABC",signature="([^"]+)"$/.exec(headers.Authorization);
  if (!match) return false;
  const bytes=Buffer.concat([Buffer.from(method+"\n"+path+"\n"+match[2]+"\n"+match[1]+"\n"),raw,Buffer.from("\n")]);
  return verify("RSA-SHA256",bytes,merchant.publicKey,Buffer.from(match[3],"base64"));
}

function setup(penny=false){
  let state={rev:0,refunds:[]},time=start;
  const mock={trade:"NOTPAY",refund:"PROCESSING",enabled:true},calls=[];
  const store={
    read:()=>structuredClone(state),
    replace:(rev,next)=>{
      if (mock.block || rev!==state.rev) return false;
      state=structuredClone(next);
      return true;
    }
  };
  const item={id:"cat",name:"猫粮",spec:"1.5kg",originalPrice:60,discountPrice:49,inStock:true,quantity:10};
  const terms={type:"minus",min:8000,value:1000,cap:0,limit:10,per:1,stack:true,show:true,
    start,end:start+3600000,useStart:start,useEnd:start+3600000};
  if(penny)Object.assign(item,{originalPrice:0.01,discountPrice:0.01});
  const due=penny?1:8800;
  const shop={...ids,maxDue:penny?1:10000,maxAge:3600000,grants:[{id:"ticket",openid:"buyer",terms}],
    catalog:()=>({at:start,approved:true,revision:"test",find:()=>item})};
  const transport=packet=>{
    const {method,path,raw}=packet;
    const body=raw.length?JSON.parse(raw):null;
    calls.push({method,path,body,verified:inspect(packet),before:store.read()});
    if(mock.intercept)return mock.intercept(packet);
    const order=state.payment.book.orders[0][1];
    if(path.endsWith("/jsapi"))return response({prepay_id:"test_session"},time);
    if(path.endsWith("/close"))return response(null,time);
    if(path.includes("/refund/"))return response({transaction_id:"txn",refund_id:"refund-001",
      out_refund_no:"refund-one",out_trade_no:order.out_trade_no,status:mock.refund,
      amount:{total:due,refund:due,payer_total:due,payer_refund:due,currency:"CNY"},
      ...mock.refundPatch},time);
    const base={...ids,out_trade_no:order.out_trade_no,trade_state:mock.trade};
    return response(mock.trade==="SUCCESS"?{...base,trade_type:"JSAPI",transaction_id:"txn",
      payer:{openid:"buyer"},amount:{total:due,payer_total:due,currency:"CNY",payer_currency:"CNY"}}:base,time);
  };
  const config={shop,serial:"123ABC",testKey:merchant.privateKey,platform,transport,store,
    enabled:()=>mock.enabled,now:()=>time};
  const open=()=>merchantRehearsal(config);
  const api=open();
  const policy={appid:ids.appid,env:"mock",access:"members",
    members:[createHash("sha256").update("fake-app:mock:buyer").digest("hex")]};
  const cloud={getWXContext:()=>({APPID:ids.appid,ENV:"mock",OPENID:"buyer"})};
  const context={environment:{WX_OPENID:"buyer",WX_APPID:ids.appid}};
  const run=(action,params,worker=api)=>worker.dispatch(policy,cloud,context,{action,...params});
  const preview=()=>run("preview",{lines:[{id:"cat",qty:penny?1:2,price:1}]});
  const buy=async()=>run("submit",{key:(await preview()).key});
  const paid=async()=>{
    const {order}=await buy();
    mock.trade="SUCCESS";
    await run("check",{id:order.id});
    return {orderId:order.id,transaction_id:"txn",amount:due,approved:true,ref:"refund-one"};
  };
  return {api,config,mock,calls,store,open,run,preview,buy,paid,tick:ms=>time+=ms};
}
test("跨环境和缺失上下文拒绝；已锁单的版本或付款人被替换，不向支付端发包",async()=>{
  const {api,store,calls}=setup();
  const event={action:"preview",lines:[{id:"cat",qty:2}]};
  const context={environment:{WX_OPENID:"buyer",WX_APPID:ids.appid}};
  for(const env of ["mock","other"]){
    const policy={appid:ids.appid,env,access:"members",
      members:[createHash("sha256").update("fake-app:"+env+":buyer").digest("hex")]};
    const cloud={getWXContext:()=>({APPID:ids.appid,ENV:env,OPENID:"buyer"})};
    assert.deepEqual(await api.dispatch(policy,cloud,env==="mock"?{}:context,event),{denied:true});
  }
  for(const field of ["owner","rev"]){
    const isolated=setup();
    const replace=isolated.store.replace;
    isolated.store.replace=(rev,next)=>{
      if(next.payment.book.orders.length){
        if(field==="owner")next.payment.book.orders[0][1].openid="other";
        else next.rev++;
      }
      return replace(rev,next);
    };
    await assert.rejects(isolated.buy());
    assert.equal(isolated.calls.length,0);
  }
  assert.equal(store.read().rev,0);
  assert.equal(calls.length,0);
});

test("查单确认与到账凭据原子保存；写失败不报成功，重新查询后只保存一次",async()=>{
  const {buy,run,store,mock,open,tick,calls}=setup();
  const {order:{id}}=await buy();
  mock.trade="SUCCESS";
  mock.block=true;
  await assert.rejects(run("check",{id}),/重新读取/);
  assert.equal(store.read().payment.book.transactions.length,0);
  assert.equal((await run("status",{id})).receipt,undefined);
  mock.block=false;
  const receipt={orderId:id,amount:8800,currency:"CNY",confirmedAt:start};
  assert.deepEqual((await run("check",{id},open())).order.receipt,receipt);
  tick(3000);
  assert.deepEqual((await run("check",{id},open())).order.receipt,receipt);
  assert.equal(calls.length,3);
  const state=store.read();
  state.payment.book.transactions=[];
  store.replace(state.rev,state);
  const bad=await run("status",{id},open());
  assert.equal(bad.status,"review");
  assert.equal(bad.receipt,undefined);
  await assert.rejects(open().refund(id,{approved:true,orderId:id,transaction_id:"txn",ref:"refund-one",amount:8800}));
  assert.equal(calls.length,3);
});

test("查单签名正确但付款人不符：转人工，不出到账凭据，不释放券",async()=>{
  const {buy,run,mock,store}=setup();
  const {order:{id}}=await buy();
  mock.intercept=()=>response({...ids,out_trade_no:id,trade_state:"SUCCESS",trade_type:"JSAPI",
    transaction_id:"txn",payer:{openid:"second"},
    amount:{total:8800,payer_total:8800,currency:"CNY",payer_currency:"CNY"}},start);
  const {order}=await run("check",{id});
  assert.equal(order.status,"review");
  assert.equal(order.receipt,undefined);
  assert.deepEqual(store.read().payment.book.transactions,[]);
  assert.deepEqual(store.read().payment.book.occupied,[["ticket",id]]);
});

test("按原始字节签名，锁单先于下单；重试查原单、复用会话不向存储写入凭据",async()=>{
  const {buy,run,calls,store}=setup();
  const {order,launch}=await buy();
  assert.ok(launch);
  assert.equal(calls[0].path,"/v3/pay/transactions/jsapi");
  assert.equal(calls[0].before.payment.sessions[0][1].attempted,true);
  assert.equal(calls[0].body.out_trade_no,order.id);
  assert.deepEqual(calls[0].body.amount,{total:8800,currency:"CNY"});
  assert.equal(calls[0].body.payer.openid,"buyer");
  assert.equal((await run("resume",{id:order.id})).launch.package,launch.package);
  assert.equal(calls.length,2);
  assert.equal(calls[1].path,"/v3/pay/transactions/out-trade-no/"+order.id+"?mchid=fake-shop");
  assert.equal(calls[1].body,null);
  assert(calls.every(c=>c.verified));
  assert.doesNotMatch(JSON.stringify(store.read()),/test_session|paySign|Authorization|privateKey/);
});

test("商户号、凭据类型、前端参数及写入失败均不能绕过提交检查",async()=>{
  const {preview,run,config,mock,calls}=setup();
  for (const patch of [{serial:"x"},{shop:{...config.shop,mchid:"other"}},{testKey:pay.publicKey}])
    assert.throws(()=>merchantRehearsal({...config,...patch}));
  const {key}=await preview();
  assert.deepEqual(await run("submit",{key,amount:1}),{denied:true});
  assert.deepEqual(await run("refund",{id:"anything"}),{denied:true});
  mock.block=true;
  await assert.rejects(run("submit",{key}),/重新读取/);
  assert.equal(calls.length,0);
});

test("预支付回执丢失，重新加载并停收后仍能补查；不再收款或重复核销",async()=>{
  const {mock,open,buy,tick,calls,store}=setup();
  mock.intercept=()=>{throw Error("network")};
  const {order,launch}=await buy();
  assert.equal(launch,undefined);
  delete mock.intercept;
  mock.enabled=false;
  mock.trade="SUCCESS";
  tick(5000);
  await open().recover();
  await open().recover();
  const {book}=store.read().payment;
  assert.equal(book.orders[0][1].status,"paid");
  assert.equal(book.transactions.length,1);
  assert.deepEqual(book.occupied,[["ticket",order.id]]);
  assert.deepEqual(calls.map(c=>c.method),["POST","GET"]);
});

test("并发取消时丢弃迟到回执；关单请求成功仍然等待已关单的查单证据",async()=>{
  const {mock,buy,run,open,calls,store,tick}=setup();
  let finish;
  mock.intercept=()=>new Promise(resolve=>{finish=resolve});
  const {key}=await run("preview",{lines:[{id:"cat",qty:2}]});
  const pending=run("submit",{key});
  const id=calls[0].body.out_trade_no;
  await run("cancel",{id},open());
  finish(response({prepay_id:"late"},start));
  await assert.rejects(pending,/重新读取/);
  delete mock.intercept;
  await open().recover();
  assert.deepEqual(calls.map(c=>c.method),["POST","GET"]);
  assert.equal(store.read().payment.book.occupied.length,1);
  tick(4000); // Stale prepay worker's reservation has expired. Recheck before closing.
  await open().recover();
  assert.equal(calls.at(-1).path,"/v3/pay/transactions/out-trade-no/"+id+"/close");
  assert.deepEqual(calls.at(-1).body,{mchid:"fake-shop"});
  assert.equal(store.read().payment.book.occupied.length,1);
  mock.trade="CLOSED";
  tick(5000);
  await open().recover();
  assert.equal(store.read().payment.book.occupied.length,0);
  assert(calls.every(c=>c.verified));
});

test("整单退款要求宿主批准和原实付，受理后必须独立查询，不自动返券",async()=>{
  const {api,open,paid,store,calls,mock}=setup();
  const approval=await paid(),id=approval.orderId;
  for (const patch of [{approved:false},{amount:1},{orderId:"other"},{transaction_id:"other"},{ref:"../invalid"}])
    await assert.rejects(api.refund(id,{...approval,...patch}));
  mock.refund="SUCCESS";
  assert.equal((await api.refund(id,approval)).action,"query_again");
  assert.equal(calls.at(-1).before.refunds.length,1);
  assert.equal(calls.at(-1).path,"/v3/refund/domestic/refunds");
  assert.deepEqual(calls.at(-1).body.amount,{total:8800,refund:8800,currency:"CNY"});
  assert.equal((await open().refund(id)).action,"record_refund");
  assert.equal(calls.at(-1).path,"/v3/refund/domestic/refunds/refund-one");
  assert.equal((await api.refund(id,approval)).action,"unchanged");
  assert.equal(store.read().payment.book.occupied.length,1);
  assert.equal(calls.length,4);
  assert(calls.every(c=>c.verified));
});

test("退款超时仅查原退款单；拒绝不可信应答，实退不足转复核",async()=>{
  const {api,open,paid,calls,mock}=setup();
  const approval=await paid(),id=approval.orderId;
  mock.intercept=()=>{throw Error("offline")};
  assert.equal((await api.refund(id,approval)).action,"query_again");
  mock.intercept=()=>({status:200,headers:{},raw:Buffer.from("{}")});
  assert.equal((await open().refund(id)).action,"query_again");
  delete mock.intercept;
  assert.equal((await open().refund(id)).action,"query_again");
  mock.refund="SUCCESS";
  mock.refundPatch={amount:{total:8800,refund:8800,currency:"CNY",payer_total:8800,payer_refund:8799}};
  assert.equal((await api.refund(id)).action,"manual_review");
  assert.equal((await api.refund(id)).action,"manual_review");
  assert.equal(calls.filter(c=>c.method==="POST" && c.path.includes("/refund/")).length,1);
});

test("跨进程发现有在途支付时只查原单；晚回执不能覆盖其他进程结果",async()=>{
  const {preview,run,open,mock,calls}=setup();
  const {key}=await preview();
  let finish;
  mock.intercept=()=>new Promise(resolve=>{finish=resolve});
  const first=run("submit",{key});
  const id=calls[0].body.out_trade_no;
  delete mock.intercept;
  const second=await run("resume",{id},open());
  assert.equal(second.launch,undefined);
  assert.deepEqual(calls.map(c=>c.method),["POST","GET"]);
  finish(response({prepay_id:"late"},start));
  await assert.rejects(first,/重新读取/);
});

test("一分模拟全流程：超额拦截，退款丢回执，重载补查后停止且只退一次",async()=>{
  const {open,mock,calls,store,paid,run,tick}=setup(true);
  assert.deepEqual(await run("preview",{lines:[{id:"cat",qty:2}]}),{unavailable:true});
  const approval=await paid();
  mock.intercept=()=>{throw Error("lost")};
  assert.equal((await open().refund(approval.orderId,approval)).action,"query_again");
  delete mock.intercept;
  mock.enabled=false;
  await open().recover();
  assert.equal(calls.length,3);
  tick(5000);
  await open().recover();
  assert.equal(store.read().refunds[0][1].status,"processing");
  mock.refund="SUCCESS";
  tick(15000);
  await open().recover();
  tick(60000);
  await open().recover();
  assert.equal(store.read().refunds[0][1].status,"refunded");
  assert.equal(calls[0].body.amount.total,1);
  assert.equal(calls[2].body.amount.refund,1);
  assert.deepEqual(calls.map(c=>c.method),["POST","GET","POST","GET","GET"]);
});
