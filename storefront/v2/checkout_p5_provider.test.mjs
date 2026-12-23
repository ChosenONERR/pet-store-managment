import test from "node:test";
import assert from "node:assert/strict";
import {Worker,MessageChannel} from "node:worker_threads";
import {once} from "node:events";
import {createHash,generateKeyPairSync,randomBytes} from "node:crypto";
import {merchantRehearsal} from "./checkout_p5_merchant.mjs";

// Each reply is tied to one private request port. Structured cloning turns
// Buffers into Uint8Arrays; recover the original bytes, never re-encode JSON.
async function ask(port,input){
  const {port1,port2}=new MessageChannel();
  try{
    const pending=once(port1,"message",{signal:AbortSignal.timeout(5000)});
    port.postMessage({...input,reply:port2},[port2]);
    const [value]=await pending;
    if(value.raw)value.raw=Buffer.from(value.raw);
    return value;
  }finally{port1.close();}
}

async function setup(t){
  const start=1800000000000;
  const merchant=generateKeyPairSync("rsa",{modulusLength:2048});
  const apiV3Key=randomBytes(32);
  const {port1,port2}=new MessageChannel();
  const peer=new Worker(new URL("./checkout_p5_provider.mjs",import.meta.url),{
    workerData:{start,wire:port2,apiV3Key,merchantKey:merchant.publicKey},transferList:[port2]});
  t.after(async()=>{port1.close();await peer.terminate();});
  const [platform]=await once(peer,"message",{signal:AbortSignal.timeout(8000)});
  const fixture=(op,id,patch)=>ask(peer,{op,id,patch});
  let now=start,state={rev:0,refunds:[]};
  const store={read:()=>structuredClone(state),replace(rev,next){
    if(rev!==state.rev)return false;
    state=structuredClone(next);
    return true;
  }};
  const item={id:"food",name:"猫粮",spec:"1.5kg",code:"9002",originalPrice:60,discountPrice:49,inStock:true,quantity:10};
  const terms={type:"minus",min:8000,value:1000,cap:0,limit:10,per:1,stack:true,show:true,
    start,end:start+3600000,useStart:start,useEnd:start+3600000};
  const shop={appid:"fake-app",mchid:"fake-shop",maxAge:3600000,maxDue:10000,
    grants:[{id:"ticket",openid:"buyer",terms}],catalog:()=>({at:start,approved:true,revision:"mock",find:()=>item})};
  const send=packet=>ask(port1,{packet});
  const mode={enabled:true};
  async function transport(packet){
    if(mode.inspect)await mode.inspect(packet);
    const response=await send(packet);
    if(mode.beforeReply)await mode.beforeReply();
    if(mode.drop){
      mode.drop=false;
      throw Error("reply lost after processing");
    }
    return response;
  }
  const open=()=>merchantRehearsal({shop,platform:{...platform,apiV3Key},testKey:merchant.privateKey,
    serial:"123ABC",store,transport,enabled:()=>mode.enabled,now:()=>now});
  const policy={appid:"fake-app",env:"mock",access:"members",
    members:["buyer","second"].map(id=>createHash("sha256").update("fake-app:mock:"+id).digest("hex"))};
  const run=(action,fields,who="buyer")=>open().dispatch(policy,
    {getWXContext:()=>({APPID:"fake-app",ENV:"mock",OPENID:who})},
    {environment:{WX_APPID:"fake-app",WX_OPENID:who}},{action,...fields});
  const preview=()=>run("preview",{lines:[{id:"food",qty:2,price:1}]});
  const buy=async()=>run("submit",{key:(await preview()).key});
  const approve=()=>{
    const order=store.read().payment.book.orders[0][1];
    return {approved:true,orderId:order.out_trade_no,transaction_id:order.transaction_id,ref:"refund_one",amount:8800};
  };
  const tick=ms=>ask(peer,{op:"advance",at:now+=ms});
  return {fixture,store,send,mode,open,run,preview,buy,approve,tick};
}

test("两位顾客同车不同优惠：不能替对方结算或读取凭据，反序到账也只确认本人金额",async t=>{
  const {fixture,run,preview,mode,store}=await setup(t);
  const second=(action,fields)=>run(action,fields,"second");
  const {key}=await preview();
  assert.deepEqual(await second("submit",{key}),{unavailable:true});
  const other=await second("preview",{lines:[{id:"food",qty:2,openid:"buyer",price:1}]});
  const sent=[];
  mode.inspect=packet=>{
    if(packet.path.endsWith("/jsapi")){
      const {payer,amount}=JSON.parse(packet.raw);
      sent.push([payer.openid,amount.total]);
    }
  };
  const a=(await run("submit",{key})).order.id;
  const b=(await second("submit",{key:other.key})).order.id;
  assert.notEqual(a,b);
  assert.deepEqual(sent,[["buyer",8800],["second",9800]]);
  for(const action of ["resume","check","cancel","status"])
    assert.deepEqual(await second(action,{id:a}),{unavailable:true});
  assert.deepEqual(await second("check",{id:b,paid:true}),{denied:true});
  await fixture("paid",b);
  const receipt=(await second("check",{id:b})).order.receipt;
  assert.deepEqual(receipt,{orderId:b,amount:9800,currency:"CNY",confirmedAt:1800000000000});
  assert.equal((await run("status",{id:a})).status,"pending");
  await fixture("paid",a);
  assert.equal((await run("check",{id:a})).order.receipt.amount,8800);
  assert.deepEqual(await run("status",{id:b}),{unavailable:true});
  assert.deepEqual((await second("status",{id:b})).receipt,receipt);
  assert.deepEqual(store.read().payment.book.occupied,[["ticket",a]]);
  assert.equal(store.read().payment.book.transactions.length,2);
});

test("独立模拟服务只认签名请求；顾客不能代传金额、回调、退款或测试控制",async t=>{
  const {send,run,preview,mode,fixture,store}=await setup(t);
  for(const action of ["paid","refunded","notify","notifyRefund","refund","recover"])
    assert.deepEqual(await run(action,{id:"fake"}),{denied:true});
  const {key,bill}=await preview();
  assert.equal(bill.due,8800);
  assert.deepEqual(await run("submit",{key,amount:1}),{denied:true});
  let original;
  mode.inspect=async packet=>{
    original=packet;
    assert.equal(store.read().payment.book.orders[0][1].due,8800);
    assert.equal(JSON.parse(packet.raw).amount.total,8800);
    for(const patch of [{raw:Buffer.from("{}")},{headers:{}},{path:"/other"}])
      assert.equal((await send({...packet,...patch})).status,403);
  };
  const result=await run("submit",{key});
  assert.ok(result.launch);
  assert.equal((await send(original)).status,403);
  assert.equal((await fixture("counts")).prepay,1);
});

test("预支付回执丢失后重复提交只返回原单，通知重放不直接入账，补查只核销一次",async t=>{
  const {fixture,open,store,mode,run,preview}=await setup(t);
  const {key}=await preview();
  mode.drop=true;
  const {order,launch}=await run("submit",{key});
  assert.equal(launch,undefined);
  assert.equal((await run("submit",{key})).order.id,order.id);
  const event=await fixture("paid",order.id);
  const wrong=await fixture("paid",order.id,{amount:{total:8800,payer_total:1,currency:"CNY",payer_currency:"CNY"}});
  for(const bad of [wrong,{out_trade_no:order.id,trade_state:"SUCCESS"},{...event,raw:Buffer.from("{}")}])
    assert.equal(await open().notify(bad),false);
  assert.equal(await open().notify(event),true);
  const revision=store.read().rev;
  assert.equal(await open().notify(event),true);
  assert.equal(store.read().rev,revision);
  assert.equal(store.read().payment.book.transactions.length,0);
  mode.enabled=false;
  await open().recover();
  assert.equal(await open().notify(event),true);
  await open().recover();
  const state=store.read(),counts=await fixture("counts");
  assert.equal(state.payment.book.transactions.length,1);
  assert.deepEqual(state.payment.book.occupied,[["ticket",order.id]]);
  assert.equal(state.payment.book.orders[0][1].status,"paid");
  assert.deepEqual([counts.prepay,counts.transactions,counts.queries],[1,1,1]);
  assert.doesNotMatch(JSON.stringify(state),/Authorization|prepay_id|paySign|ciphertext|privateKey/);
});

test("退款回执丢失：未核准、错单、金额不符与明文通知无效；核准后停收仍按原号补查",async t=>{
  const {fixture,open,store,mode,buy,approve,tick}=await setup(t);
  const {order}=await buy();
  const paid=await fixture("paid",order.id);
  await tick(5000);
  await open().recover(); // Simulate a missing payment callback.
  const approval=approve();
  await assert.rejects(open().refund(order.id,{...approval,approved:false}));
  assert.equal((await fixture("counts")).refundRequests,0);
  mode.enabled=false;
  mode.drop=true;
  assert.equal((await open().refund(order.id,approval)).action,"query_again");
  const before=store.read(),event=await fixture("refunded",approval.ref);
  for(const patch of [{amount:{total:8800,refund:8800,payer_total:8800,payer_refund:1}},
    {mchid:"other"},{out_trade_no:"other"},{transaction_id:"other"},{out_refund_no:"other"}])
    assert.equal(open().notifyRefund(await fixture("refunded",approval.ref,patch)),false);
  for(const bad of [paid,{refund_status:"SUCCESS"},{...event,raw:Buffer.from("{}")}])
    assert.equal(open().notifyRefund(bad),false);
  assert.equal(await open().notify(event),false);
  assert.deepEqual(store.read(),before);
  assert.equal(open().notifyRefund(event),true);
  const pending=store.read();
  assert.equal(pending.refunds[0][1].status,"processing");
  assert.equal(open().notifyRefund(event),true);
  assert.equal(store.read().rev,pending.rev);
  await open().recover();
  assert.equal(store.read().refunds[0][1].status,"refunded");
  assert.equal(open().notifyRefund(event),true);
  assert.equal((await open().refund(order.id,approval)).action,"unchanged");
  await tick(60000);
  await open().recover();
  const counts=await fixture("counts");
  assert.deepEqual([counts.refundRequests,counts.refunds,counts.refundQueries],[1,1,1]);
  assert.equal(store.read().payment.book.occupied.length,1);
});

test("已验签的退款通知与独立查询结论冲突，转人工复核，不重复退款",async t=>{
  const {fixture,open,store,buy,approve}=await setup(t);
  const {order}=await buy();
  await open().notify(await fixture("paid",order.id));
  await open().recover();
  const approval=approve();
  await open().refund(order.id,approval);
  const conflict=await fixture("refunded",approval.ref,{refund_status:"ABNORMAL"});
  assert.equal(open().notifyRefund(conflict),true);
  await open().recover();
  const record=store.read().refunds[0][1];
  assert.equal(record.review,true);
  assert.equal(record.status,"processing");
  assert.equal(record.next,null);
  assert.equal((await open().refund(order.id,approval)).action,"manual_review");
  assert.equal((await fixture("counts")).refundRequests,1);
});

test("退款通知先于下单应答，旧回执不能覆盖待查记录；相互矛盾的通知冻结自动处理",async t=>{
  const {fixture,open,store,buy,approve,mode}=await setup(t);
  const {order}=await buy();
  await open().notify(await fixture("paid",order.id));
  await open().recover();
  const approval=approve();
  let queued;
  mode.beforeReply=async()=>{
    queued=open().notifyRefund(await fixture("refunded",approval.ref));
  };
  assert.equal((await open().refund(order.id,approval)).action,"query_again");
  delete mode.beforeReply;
  assert.equal(queued,true);
  assert.equal(store.read().refunds[0][1].noticeStatus,"SUCCESS");
  assert.equal(open().notifyRefund(await fixture("refunded",approval.ref,{refund_status:"CLOSED"})),false);
  await open().recover();
  assert.equal(store.read().refunds[0][1].review,true);
  assert.equal((await fixture("counts")).refundRequests,1);
});
