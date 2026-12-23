import test from "node:test";
import assert from "node:assert/strict";
import {createCipheriv,createHash,generateKeyPairSync,randomBytes,sign} from "node:crypto";
import {attachPaymentHttp,paymentCallback} from "./checkout_p5_pay_common.mjs";
import {wechatOrder,wechatNoticeTarget,wechatRefundHost,wechatRecoveryHandler} from "./checkout_p5_cloudbase_pay.mjs";
import {restrictedPayment} from "./checkout_p5_restricted.mjs";
import {wechatCashier} from "./checkout_p5_cashier.cjs";
import {page} from "./checkout_p5_prepay_phone.mjs";

test("扫码、刷新及未放行时点击都只读，状态变化不自动拉起付款",async()=>{
  const ops=[];
  const view=page({orderId:"1".repeat(32)},{cloud:{async callFunction({data}){
    ops.push(data.op);return {result:{state:ops.length===1?"locked":"ready"}};
  }},requestPayment(){}},wechatCashier);
  view.setData=data=>Object.assign(view.data,data);
  await view.onLoad();
  await view.submit();
  await view.check();
  assert.deepEqual(ops,["status","status"]);
  assert.equal(view.data.state,"ready");
});

const wxPay=generateKeyPairSync("rsa",{modulusLength:2048});
const platformKey={serial:"PUB_KEY_ID_UNIT",publicKey:wxPay.publicKey};
function signed(data,time){
  const raw=Buffer.from(JSON.stringify(data,null,2));
  const stamp=String(Math.floor(time/1000)),nonce="unit-nonce";
  const message=Buffer.concat([Buffer.from(stamp+"\n"+nonce+"\n"),raw,Buffer.from("\n")]);
  return {raw,headers:{"wechatpay-timestamp":stamp,"wechatpay-nonce":nonce,"wechatpay-serial":platformKey.serial,
    "wechatpay-signature":sign("RSA-SHA256",message,wxPay.privateKey).toString("base64")}};
}

function fixture(){
  const appid="wx"+"a".repeat(16),env="unit-env",openid="unit_customer",mchid="1234567890";
  const owner=createHash("sha256").update([appid,env,openid].join(":")).digest("hex");
  const orderId="c".repeat(32),batch="unit",payFunction="unit-pay-common";
  let time=1800000000000;
  const policy={appid,env,mchid,owner,orderId,batch,payFunction,until:time+900000,routesVerified:true};
  const context={environment:{WX_APPID:appid,WX_OPENID:openid}};
  const cloud={getWXContext:()=>({APPID:appid,ENV:env,OPENID:openid})};
  const row={_id:orderId,appid,mchid,batch,out_trade_no:orderId,openid:owner,due:1,currency:"CNY",
    until:policy.until,status:"pending",rev:0};
  const filters=[],requests=[],launches=[],events=[],opts={},writes=[];
  const collection={where:q=>{
    filters.push(q);
    const match=()=>Object.keys(q).every(k=>q[k]===row[k]);
    return {get:async()=>({data:match()?[structuredClone(row)]:[]}),update:async({data})=>{
      if(opts.writeError)throw Error("offline");
      if(opts.pause)await opts.pause;
      if(opts.conflict||!match())return {stats:{updated:0}};
      writes.push(structuredClone(data));
      Object.assign(row,structuredClone(data));
      return {stats:{updated:1}};
    }};
  }};
  const tx={out_trade_no:orderId,transaction_id:"txn123456"};
  const amount={total:1,currency:"CNY",payer_total:1,payer_currency:"CNY"};
  const paid={...tx,appid,mchid,amount,payer:{openid},trade_state:"SUCCESS",trade_type:"JSAPI"};
  const approval={orderId,approved:true,amount:1,transaction_id:tx.transaction_id,ref:"refund01"};
  const returned={...tx,refund_id:"r123",out_refund_no:approval.ref,status:"SUCCESS",
    amount:{...amount,refund:1,payer_refund:1}};
  function init(config){
    assert.deepEqual(config,{env,endPointMode:"GATEWAY"});
    return {async callFunction(request,cb,config){
      requests.push(request);
      assert.equal(config.retryOptions.retries,0);
      const launch={appId:appid,timeStamp:String(time/1000),nonceStr:"abc",package:"prepay_id=trial",signType:"RSA",paySign:"test"};
      const data={
        order:launch,query_order_by_out_trade_no:paid,refund:{status:"SUCCESS"},refund_query:returned
      }[request.data._action?.slice("wxpay_".length)];
      if(opts.offline)throw Error("offline");
      const {raw,headers}=signed(data===launch?{prepay_id:"trial"}:data,time);
      const result={code:0,data:{status:200,data,proof:{headers,body:raw.toString("base64")}}};
      opts.change?.(result);
      return opts.bad??{requestId:"unit",result:opts.object?result:JSON.stringify(result)};
    }};
  }
  const open=(extra={})=>wechatOrder({policy,cloud,collection,init,platformKey,now:()=>time,
    allowOrder:()=>!opts.stop,allowRefund:()=>!!opts.approved,...extra});
  const platform={cloud:{async callFunction({name,data}){
    events.push({name,data});
    return {result:await open().customer({...data,userInfo:{}},context)};
  }},requestPayment(p){launches.push(p);p.success();}};
  return {policy,open,row,context,approval,filters,requests,launches,events,opts,paid,returned,collection,writes,now:()=>time,
    pay:wechatCashier({platform,orderId}),advance:ms=>time+=ms,
    call:(op="start",api=open())=>api.customer({orderId,op},context)};
}

test("小程序只传原单，收银台成功后查单，后台审批后查退款；不保存原始微信身份",async()=>{
  const {pay,requests,events,policy,row,filters,launches,open,opts,approval}=fixture();
  const {orderId,payFunction}=policy;
  await Promise.all([pay(),pay()]);
  assert.equal(launches.length,1);
  assert.equal(row.status,"paid");
  assert.deepEqual(events,["start","check"].map(op=>({name:"checkoutP5WechatOrder",data:{op,orderId}})));
  assert.equal(requests[0].data.payer.openid,"unit_customer");
  assert.equal(requests[0].data.amount.total,1);
  assert.equal(Date.parse(requests[0].data.time_expire),policy.until);
  assert(!JSON.stringify({row,filters,events,launches}).includes("unit_customer"));
  assert((await open().host.refund(approval)).denied);
  opts.approved=true;
  assert((await open().host.refund({...approval,orderId:"other"})).denied);
  assert.equal((await open().host.refund(approval)).state,"checking");
  assert.equal(row.refund.status,"processing");
  opts.approved=false;
  assert.equal((await open().host.recheck()).state,"refunded");
  assert.equal((await pay()).state,"refunded");
  assert.deepEqual(requests.map(r=>r.data._action),["wxpay_order","wxpay_query_order_by_out_trade_no","wxpay_refund","wxpay_refund_query"]);
  assert(requests.every(r=>r.method==="POST"&&r.name===payFunction&&!r.url&&r.header["X-Tcb-Webfn"]==="true"&&!r.header["x-wx-openid"]));
});

test("非登记本人、注入金额、跨订单、默认未授权、路由未确认和临期均不发起",async()=>{
  const {policy,open,context,call,requests,advance,row}=fixture();
  const start={op:"start",orderId:policy.orderId};
  for(const event of [{...start,amount:1},{...start,op:"refund"},{...start,orderId:"other"}])
    assert((await open().customer(event,context)).denied);
  assert((await open().customer(start,{environment:{}})).denied);
  assert((await call("start",open({allowOrder:undefined}))).denied);
  assert((await call("start",open({policy:{...policy,routesVerified:false}}))).denied);
  advance(840000);
  assert((await call()).denied);
  assert.equal(row.rev,0);
  assert.equal(requests.length,0);
});

test("返回异常或丢失不能入账，停收后仍按原单查回，不能重付",async()=>{
  const {open,call,opts,row,requests,advance}=fixture();
  opts.offline=true;
  assert.equal((await call()).state,"checking");
  opts.offline=false;
  opts.bad={requestId:"unit",result:{code:1,data:{trade_state:"SUCCESS"}}};
  assert.equal((await call()).state,"checking");
  assert.equal(row.status,"pending");
  opts.bad=null;
  opts.stop=true;
  advance(10000);
  assert.equal((await open().host.recover()).state,"paid");
  assert.equal((await call()).state,"paid");
  assert.equal(requests.filter(r=>r.data._action==="wxpay_order").length,1);
});

test("手机查询和后台补查都核对付款人",async()=>{
  for(const background of [false,true]){
    const {open,paid,call,row}=fixture();
    await call();
    paid.payer.openid="someone_else";
    const result=background?await open().host.recheck():await call("check");
    assert.equal(result.state,"blocked");
    assert.equal(row.status,"pending");
    assert.equal(row.review,true);
  }
});

test("认证后先持久化催查，重复、并发、写冲突、离线及退款串商户不误记",async()=>{
  const {open,policy,paid,returned,call,row,requests,opts,approval,now,advance}=fixture();
  await call();
  const {host}=open();
  const callback=paymentCallback({enqueue:host.enqueue,verifyForward:async(kind,p)=>p.trusted});
  const notify=(data=paid,kind="payment")=>callback(kind,{trusted:data}).then(r=>r.status);
  assert.equal(await notify({...paid,out_trade_no:"other"}),500);
  assert.equal((await callback("payment",{body:{ParsedContent:paid}})).status,500);
  opts.conflict=true;
  assert.equal(await notify(),500);
  assert(row.next>now());
  opts.conflict=false;
  const rev=row.rev;
  assert.deepEqual(await Promise.all([notify(),notify()]),[200,200]);
  assert.equal(row.rev,rev+1);
  assert.equal(row.next,now());
  assert.equal(requests.length,1);
  opts.offline=true;
  assert.equal((await host.recover()).state,"checking");
  assert.equal(row.status,"pending");
  opts.offline=false;
  advance(15000);
  assert.equal((await open().host.recover()).state,"paid");
  assert.equal(await notify(),200);
  assert.equal(await notify({...paid,transaction_id:"other"}),500);
  opts.approved=true;
  await host.refund(approval);
  const notice={...returned,mchid:policy.mchid,refund_status:"SUCCESS"};
  assert.equal(await notify({...notice,out_refund_no:"other"},"refund"),500);
  assert.equal(await notify(notice,"refund"),200);
  returned.mchid="other";
  assert.equal((await host.recover()).state,"checking");
  assert.equal(row.refund.status,"processing");
  returned.mchid=policy.mchid;
  advance(60000);
  assert.equal((await open().host.recover()).state,"refunded");
  assert.equal(await notify(notice,"refund"),200);
  assert.equal(await notify({...notice,refund_id:"other"},"refund"),500);
  assert.equal(requests.filter(r=>r.data._action==="wxpay_refund").length,1);
});

test("缺签、错签、过期、错误序列号、篡改与 SDK 内层错误均保留待查",async()=>{
  const {opts,open,call,row,now,paid}=fixture();
  assert((await call("start",open({platformKey:null}))).denied);
  assert.equal(row.rev,0);
  opts.object=true;
  assert.equal((await call()).state,"launch");
  for(const change of [
    r=>delete r.data.proof,
    r=>r.data.proof.headers["wechatpay-serial"]="other",
    r=>r.data.proof.headers["wechatpay-signature"]="AAAA",
    r=>r.data.proof.body=Buffer.from(JSON.stringify(paid)).toString("base64"),
    r=>r.data.data={...paid,transaction_id:"different"},
    r=>r.data.status=401,
    r=>r.code=-1,
    r=>{const old=signed(paid,now()-302000);r.data.proof={headers:old.headers,body:old.raw.toString("base64")};}
  ]){
    opts.change=change;
    assert.equal((await call("check")).state,"checking");
    assert.equal(row.status,"pending");
    assert.equal(row.review,undefined);
  }
  opts.change=null;
  assert.equal((await call("check")).state,"paid");
});

test("预支付标识及小程序必须匹配，不能把未核实的参数交给收银台",async()=>{
  for(const bad of [{appId:"other"},{package:"prepay_id=other"}]){
    const {call,opts}=fixture();
    opts.change=r=>Object.assign(r.data.data,bad);
    assert.deepEqual(await call(),{state:"checking"});
  }
});

function notificationFixture(){
  const f=fixture();
  const {policy,now,collection}=f;
  const key=randomBytes(16).toString("hex"),collectionName="checkout_p5_wechat_unit01";
  const env={appId:policy.appid,merchantId:policy.mchid,apiV3Key:key,wxPayPublicKeyId:platformKey.serial,
    wxPayPublicKey:wxPay.publicKey.export({format:"pem",type:"spki"})};
  const cloud={DYNAMIC_CURRENT_ENV:policy.env,init:({env})=>assert.equal(env,policy.env),
    database:()=>({collection:name=>{assert.equal(name,collectionName);return collection;}})};
  class Sdk {createHttp(){}}
  const serve=(overrides={})=>restrictedPayment(env,overrides.Sdk??Sdk,scope=>
    wechatNoticeTarget({policy,collectionName,now,...overrides},scope,cloud));
  const handle=serve();
  function packet(data,kind="transaction"){
    const nonce=randomBytes(6).toString("hex");
    const cipher=createCipheriv("aes-256-gcm",Buffer.from(key),Buffer.from(nonce));
    cipher.setAAD(Buffer.from(kind));
    const bytes=Buffer.concat([cipher.update(JSON.stringify(data)),cipher.final(),cipher.getAuthTag()]);
    return signed({event_type:kind==="transaction"?"TRANSACTION.SUCCESS":"REFUND."+data.refund_status,
      resource_type:"encrypt-resource",resource:{original_type:kind,associated_data:kind,
        algorithm:"AEAD_AES_256_GCM",nonce,ciphertext:bytes.toString("base64")}},now());
  }
  const send=async({raw,headers},handler=handle)=>(await handler("/",raw,headers)).status;
  return {...f,serve,send,packet};
}

test("受限入口→原始支付通知→单笔管理员锁单：验签、核价、核人后只提前补查",async()=>{
  const {policy,call,packet,send,serve,row,paid,filters,writes,opts,requests,now,open}=notificationFixture();
  assert.throws(()=>serve({collectionName:"other"}));
  assert.throws(()=>serve({policy:{...policy,mchid:"1234567891"}}));
  assert.equal(await send(packet(paid)),500);
  await call();
  const original=packet(paid),rev=row.rev;
  const reads=filters.length;
  for(const patch of [{payer:{openid:"wrong"}},{amount:{...paid.amount,total:100}},
    {amount:{...paid.amount,payer_total:0}},{trade_type:"NATIVE"},{out_trade_no:"other"}])
    assert.equal(await send(packet({...paid,...patch})),500);
  assert.equal(await send({...original,raw:Buffer.concat([original.raw,Buffer.from(" ")])}),500);
  assert.equal(await send({...original,raw:Buffer.from(JSON.stringify({ParsedContent:paid,rawData:paid}))}),500);
  assert.equal(filters.length,reads);
  opts.writeError=true;
  assert.equal(await send(original),500);
  opts.writeError=false;
  assert.equal(row.rev,rev);
  assert.deepEqual(await Promise.all([send(original),send(original)]),[200,200]);
  assert.equal(row.status,"pending");
  assert.equal(row.rev,rev+1);
  assert.deepEqual(writes.at(-1),{rev:rev+1,next:now()});
  assert.equal(requests.length,1);
  assert.equal((await open().host.recover()).state,"paid");
  assert.equal(await send(original),200);
  assert(!JSON.stringify({row,writes,filters}).includes(paid.payer.openid));
});

test("仅通知模式：SDK 封装不改变签名原文，空锁单不产生商户请求",async()=>{
  const {policy,open,serve,send,packet,paid,call,row,requests}=notificationFixture();
  const pinned={...policy,routesVerified:false,noticeOnly:true};
  const api=open({policy:pinned});
  assert.deepEqual(await api.host.recover(),{state:"idle",locked:true});
  assert((await call("start",api)).denied);
  const endpoint=serve({policy:pinned});
  const {raw,headers}=packet(paid);
  const wrap=bytes=>({raw:Buffer.from(JSON.stringify({_action:"p5_notice",headers,
    body:bytes.toString("base64"),envName:policy.env})),headers:{}});
  assert.equal(await send(wrap(raw),endpoint),500);
  assert.equal(requests.length,0);
  await call();
  assert.equal(await send(wrap(Buffer.concat([raw,Buffer.from(" ")])),endpoint),500);
  assert.equal(await send(wrap(raw),endpoint),200);
  assert.equal(row.status,"pending");
  assert.deepEqual(await api.host.recover(),{denied:true});
  assert.equal(requests.length,1);
});

test("补查写入超时不确认，迟到的写入和重试只更新一次",async t=>{
  const {row,call,opts,send,packet,paid,writes}=notificationFixture();
  await call();
  t.mock.timers.enable({apis:["setTimeout"]});
  let resume;
  opts.pause=new Promise(resolve=>{resume=resolve;});
  const original=packet(paid),rev=row.rev,prior=writes.length;
  const first=send(original);
  await new Promise(resolve=>setImmediate(resolve));
  t.mock.timers.tick(3500);
  assert.equal(await first,500);
  assert.equal(row.rev,rev);
  opts.pause=null;
  assert.equal(await send(original),200);
  resume();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(row.rev,rev+1);
  assert.equal(writes.length,prior+1);
  assert.equal(row.status,"pending");
});

test("原始退款通知核对原支付与退款单，补查后才确认，不重发退款",async()=>{
  const {policy,call,packet,send,row,returned,opts,requests,open,approval}=notificationFixture();
  await call();
  await call("check");
  const notice={...returned,mchid:policy.mchid,refund_status:"SUCCESS",amount:{...returned.amount}};
  delete notice.amount.currency;
  delete notice.amount.payer_currency;
  delete notice.status;
  const notify=(patch={})=>send(packet({...notice,...patch},"refund"));
  assert.equal(await notify(),500);
  opts.approved=true;
  await open().host.refund(approval);
  opts.approved=false;
  for(const patch of [{transaction_id:"other"},{out_refund_no:"other"},{amount:{...notice.amount,refund:2}}])
    assert.equal(await notify(patch),500);
  assert.equal(await notify(),200);
  assert.equal(row.refund.status,"processing");
  assert.equal((await open().host.recover()).state,"refunded");
  assert.equal(await notify(),200);
  assert.equal(await notify({refund_status:"ABNORMAL"}),500);
  assert.equal(requests.filter(r=>r.data._action==="wxpay_refund").length,1);
});

function refundFixture(){
  const f=notificationFixture();
  const {policy,row,approval,returned,opts,now,serve,open,advance}=f;
  const transaction_id="4200000012345678901234567890";
  Object.assign(row,{transaction_id,status:"paid",rev:2,attempted:true,confirmedAt:now()});
  Object.assign(approval,{transaction_id});
  Object.assign(returned,{transaction_id,channel:"ORIGINAL"});
  advance(12*3600000);
  const url="https://unit-env-123.ap-shanghai.app.tcloudbase.com/p5/wechat/notify";
  const bill={matched:true,status:"SUCCESS",amount:1,currency:"CNY",orderId:policy.orderId,
    appid:policy.appid,mchid:policy.mchid,transaction_id};
  Object.assign(policy,{prepay:false,refundNotifyUrl:url,paymentNotifyUrl:url,
    refundOnly:{bill,ref:approval.ref,from:now(),until:now()+600000,queryUntil:now()+3600000}});
  const calls=[],messages=[];
  const path="https://api.mch.weixin.qq.com/v3/refund/domestic/refunds";
  class RefundSdk {
    createHttp(http){this.http=http;}
    refunds(params){return this.http.post(path,params,{});}
    find_refunds(ref){return this.http.get(path+"/"+ref,{});}
  }
  const handle=serve({Sdk:RefundSdk,allowRefund:()=>opts.approved===true,
    request:async(url,{method,body})=>{
      calls.push({url,method,body:body&&JSON.parse(body)});
      if(method==="POST"&&opts.lost)throw Error("timeout");
      const reply={...returned,...(method==="POST"?opts.receipt:opts.query)};
      const {raw,headers}=signed(reply,now());
      if(opts.tamper)raw[0]^=1;
      return new Response(raw,{headers});
    }});
  const invoke=data=>handle("/",Buffer.from(JSON.stringify(data)),{});
  const init=()=>({async callFunction({data}){
    messages.push(data);
    const r=await invoke({...data,envName:policy.env});
    return {requestId:"test",statusCode:r.status,result:r.body};
  }});
  const api=open({init});
  const options={policy,init,platformKey,now,allowRefund:()=>opts.approved===true,
    collectionName:"checkout_p5_wechat_unit01",triggerName:"test-only"};
  const dbCloud={init(){},database:()=>({collection:()=>f.collection})};
  const notify=async(overrides={})=>{
    const {status,...data}=returned;
    const n=f.packet({...data,refund_status:status,mchid:policy.mchid,...overrides},"refund");
    return f.send(n,handle);
  };
  return {...f,api,notify,invoke,calls,messages,path,bill,options,dbCloud};
}

test("一分原路退款：仅后台独立审批能申请，定时器即使收到审批参数也只能查单",async()=>{
  const {options,dbCloud,opts,approval,calls,row,advance}=refundFixture();
  assert.throws(()=>wechatRefundHost({...options,allowRefund:undefined},dbCloud),/审批/);
  const host=wechatRefundHost(options,dbCloud);
  const tick=wechatRecoveryHandler(options,dbCloud);
  const event={Type:"Timer",TriggerName:options.triggerName,...approval};
  assert.deepEqual(await host.refund(approval),{denied:true});
  opts.approved=true;
  assert.deepEqual(await tick({...event,TriggerName:"other"}),{denied:true});
  await tick(event);
  assert.equal(row.refund,undefined);
  assert.equal(calls.length,0);
  await host.refund(approval);
  opts.approved=false;
  advance(60001);
  assert.equal((await tick(event)).state,"refunded");
  await tick(event);
  assert.deepEqual(calls.map(c=>c.method),["POST","GET"]);
});

test("一分原路退款：未核账、未审批、非原单或超时均不写单、不出网",async()=>{
  const {api,opts,row,calls,approval,policy,context,advance,bill,invoke,writes}=refundFixture();
  assert.deepEqual(await api.host.refund(approval),{denied:true});
  opts.approved=true;
  for(const op of ["refund","start","check","status"])
    assert.deepEqual(await api.customer({op,orderId:policy.orderId},context),{denied:true});
  for(const key of ["matched","orderId","transaction_id","mchid","amount","currency","status"]){
    const before=bill[key];
    bill[key]=false;
    await api.host.refund(approval);
    bill[key]=before;
  }
  for(const patch of [{amount:2},{approved:false},{orderId:"other"},{transaction_id:"other"},{ref:"other01"}])
    assert.deepEqual(await api.host.refund({...approval,...patch}),{denied:true});
  assert.equal((await invoke({_action:"wxpay_refund",out_trade_no:policy.orderId,grant:"1".repeat(64)})).status,403);
  advance(600000);
  assert.deepEqual(await api.host.refund(approval),{denied:true});
  assert.equal(row.refund,undefined);
  assert.equal(calls.length+writes.length,0);
});

test("一分原路退款：并发一次，签名受理不算成功，验签通知只催查，审批过期仍可查原单",async()=>{
  const {api,notify,invoke,approval,opts,policy,row,calls,messages,path,advance,returned}=refundFixture();
  opts.approved=true;
  await Promise.all([api.host.refund(approval),api.host.refund(approval)]);
  assert.deepEqual(calls,[{url:path,method:"POST",body:{transaction_id:approval.transaction_id,
    out_refund_no:approval.ref,amount:{total:1,refund:1,currency:"CNY"},notify_url:policy.paymentNotifyUrl}}]);
  assert.equal(row.refund.status,"processing");
  assert.equal(row.refund.refund_id,returned.refund_id);
  assert.equal((await invoke(messages[0])).status,403);
  assert.equal(await notify({refund_id:"other"}),500);
  assert.equal(await notify(),200);
  assert.equal(row.refund.status,"processing");
  opts.approved=false;
  advance(600001);
  assert.deepEqual(await api.host.recover(),{state:"refunded"});
  assert.equal(await notify(),200);
  assert.equal(row.refund.status,"refunded");
  assert.equal(calls[1].url,path+"/"+approval.ref);
  assert.equal(calls[1].method,"GET");
  assert.equal((await invoke(messages[1])).status,403);
  assert.equal(calls.length,2);
  assert(!JSON.stringify(row).includes(messages[0].grant));
});

test("丢失申请回执只查原退款单，错签、处理中不记成功，到期停止",async()=>{
  const {api,approval,opts,row,calls,advance}=refundFixture();
  opts.approved=true;
  opts.lost=true;
  await api.host.refund(approval);
  opts.tamper=true;
  await api.host.refund(approval);
  opts.tamper=false;
  opts.query={status:"PROCESSING"};
  await api.host.recheck();
  assert.equal(row.refund.status,"processing");
  assert.equal(row.review,undefined);
  advance(3600000);
  assert.deepEqual(await api.host.recover(),{denied:true});
  assert.deepEqual(await api.host.recheck(),{denied:true});
  assert.deepEqual(calls.map(c=>c.method),["POST","GET","GET"]);
});

test("异常、关闭、非原路、错金额和冲突流水均转人工，不再发起退款",async()=>{
  for(const patch of [{status:"ABNORMAL"},{status:"CLOSED"},{channel:"OTHER_BANKCARD"},
    {amount:{total:1,refund:2}},{transaction_id:"other"},{refund_id:"other"}]){
    const {api,approval,opts,row,calls}=refundFixture();
    opts.approved=true;
    opts.receipt={status:"PROCESSING"};
    await api.host.refund(approval);
    opts.query=patch;
    assert.deepEqual(await api.host.recheck(),{state:"blocked"});
    assert.equal(row.review,true);
    assert.notEqual(row.refund.status,"refunded");
    await api.host.refund(approval);
    assert.deepEqual(calls.map(c=>c.method),["POST","GET"]);
  }
});

function prepayFixture(){
  const f=fixture();
  const {policy,collection,paid,opts,now,open,context}=f;
  const url="https://unit-env-123.ap-shanghai.app.tcloudbase.com/p5/wechat/notify";
  Object.assign(policy,{prepay:true,paymentNotifyUrl:url,queryUntil:policy.until+3600000});
  f.row.launchGrant=null;
  f.row.released=true;
  const env={appId:policy.appid,merchantId:policy.mchid,apiV3Key:randomBytes(16).toString("hex"),
    wxPayPublicKeyId:platformKey.serial,wxPayPublicKey:wxPay.publicKey.export({format:"pem",type:"spki"})};
  const calls=[],messages=[],launches=[];
  const origin="https://api.mch.weixin.qq.com/v3/pay/transactions";
  class Sdk {
    createHttp(http){this.http=http;}
    async transactions_jsapi(data){
      const r=await this.http.post(origin+"/jsapi",{appid:policy.appid,mchid:policy.mchid,...data},{});
      r.data={appId:policy.appid,timeStamp:String(now()/1000),nonceStr:"test",signType:"RSA",
        package:"prepay_id="+r.data.prepay_id,paySign:"test-only"};
      return r;
    }
    query({out_trade_no}){return this.http.get(origin+"/out-trade-no/"+out_trade_no+"?mchid="+policy.mchid,{});}
  }
  const cloud={init(){},database:()=>({collection:()=>collection})};
  const bind=(extra={})=>restrictedPayment(env,Sdk,scope=>wechatNoticeTarget({
    policy,collectionName:"checkout_p5_wechat_unit01",now,allowOrder:()=>!opts.stop,
    request:async(url,{body,method})=>{
      calls.push({url,method,body:body&&JSON.parse(body)});
      if(opts.timeout&&body)throw Error("disconnected");
      const {raw,headers}=signed(body?{prepay_id:"unit"}:paid,now());
      if(opts.tamper)raw[0]=0;
      return new Response(raw,{headers});
    },...extra},scope,cloud));
  const privateHandler=bind();
  const invoke=(data,path="/")=>privateHandler(path,Buffer.from(JSON.stringify(data)),{});
  const api=open({init:()=>({callFunction:async({data})=>{
    messages.push(data);
    const r=await invoke({...data,envName:policy.env});
    return {requestId:"unit",statusCode:r.status,result:r.body};
  }})});
  const platform={cloud:{callFunction:async({data})=>({result:await api.customer(data,context)})},
    requestPayment(params){launches.push(params);opts.cancel?params.fail():params.success();}};
  return {...f,api,bind,invoke,calls,messages,launches,pay:wechatCashier({platform,orderId:policy.orderId})};
}

test("真机附加字段不参与订单和身份判断，错环境、越权字段和错误身份仍拒绝",async()=>{
  const {row,api,policy,context,writes,calls}=prepayFixture();
  row.released=false;
  const event={op:"status",orderId:policy.orderId,envName:policy.env,metadata:{},userInfo:{openId:"ignored"}};
  assert.deepEqual(await api.customer(event,context),{state:"locked"});
  assert.deepEqual(await api.customer(event,{}),{denied:true});
  for(const extra of [{envName:"other"},{released:true},{amount:1},{payer:{}},{op:"refund"},{orderId:"other"}])
    assert.deepEqual(await api.customer({...event,...extra},context),{denied:true});
  assert.equal(writes.length+calls.length,0);
});

test("店主预览只读，未授权不能发起交易，放行后仍须主动点击",async()=>{
  const {row,api,call,calls,writes,policy,context,advance}=prepayFixture();
  row.released=false;
  assert.deepEqual(await call("status",api),{state:"locked"});
  assert.deepEqual(await api.customer({op:"status",orderId:policy.orderId},{}),{denied:true});
  assert.deepEqual(await api.customer({op:"start",orderId:policy.orderId,released:true},context),{denied:true});
  await assert.rejects(call("start",api),/未找到本批锁单/);
  row.released=true;
  assert.deepEqual(await call("status",api),{state:"ready"});
  advance(900000);
  assert.deepEqual(await call("status",api),{state:"expired"});
  assert.equal(writes.length+calls.length,0);
});

test("店主收银台贯通私有 SDK：双击仅一次、金额和回调固定、查询验签才记账",async()=>{
  const {pay,calls,policy,row,launches,messages,writes,invoke}=prepayFixture();
  const replies=await Promise.all([pay(),pay()]);
  assert(replies.every(x=>x.state==="paid"));
  assert.equal(launches.length,1);
  assert.equal(launches[0].package,"prepay_id=unit");
  assert.deepEqual(calls.map(c=>c.method),["POST","GET"]);
  assert.deepEqual(calls[0].body.amount,{total:1,currency:"CNY"});
  assert.equal(calls[0].body.notify_url,policy.paymentNotifyUrl);
  assert.equal(calls[0].body.payer.openid,"unit_customer");
  assert.equal(Date.parse(calls[0].body.time_expire),policy.until);
  assert.equal(row.status,"paid");
  for(const msg of messages){
    assert(!JSON.stringify({writes,launches}).includes(msg.grant));
    assert.equal((await invoke(msg)).status,403);
  }
  assert.equal(calls.length,2);
});

test("预支付未批准或查单时限未配置不占用订单，取消后只查原单",async()=>{
  const {policy,call,api,opts,calls,row,pay,launches}=prepayFixture();
  opts.stop=true;
  assert((await call("start",api)).denied);
  opts.stop=false;
  const end=policy.queryUntil;
  delete policy.queryUntil;
  assert((await call("start",api)).denied);
  assert.equal(row.rev,0);
  assert.equal(calls.length,0);
  policy.queryUntil=end;
  opts.cancel=true;
  // A lost client callback can report cancellation even when the merchant
  // query already confirms payment. Only the query is authoritative.
  assert.equal((await pay()).state,"paid");
  assert.equal((await pay()).state,"paid");
  assert.equal(launches.length,1);
  assert.deepEqual(calls.map(c=>c.method),["POST","GET"]);
});

test("私有入口拒绝直接调用、串身份、注入金额、重复授权和非专用回调",async()=>{
  const {bind,invoke,calls,policy,api,call,opts,row,messages,advance}=prepayFixture();
  assert.throws(()=>bind({policy:{...policy,paymentNotifyUrl:"https://example.invalid/p5/wechat/notify"}}));
  assert.equal((await invoke({_action:"wxpay_refund"})).status,403);
  assert.equal((await invoke({_action:"wxpay_order",out_trade_no:policy.orderId})).status,403);
  opts.timeout=true;
  assert.equal((await call("start",api)).state,"checking");
  assert.equal(row.status,"pending");
  const [msg]=messages;
  for(const patch of [{},{amount:{total:2}},{payer:{openid:"other"}},{grant:"a".repeat(64)}])
    assert.equal((await invoke({...msg,...patch})).status,403);
  assert.equal(calls.length,1);
  opts.stop=true;
  opts.tamper=true;
  assert.equal((await call("check",api)).state,"checking");
  assert.equal(row.status,"pending");
  advance(900001);
  opts.tamper=false;
  assert.equal((await api.host.recover()).state,"paid");
  assert.deepEqual(calls.map(c=>c.method),["POST","GET","GET"]);
});

test("微信原始通知验签解密，拒绝密文篡改和未经核验的网关明文",async()=>{
  const {open,call,now,row,paid}=fixture();
  await call();
  const apiV3Key=randomBytes(32),nonce="123456789012";
  const cipher=createCipheriv("aes-256-gcm",apiV3Key,Buffer.from(nonce));
  const ciphertext=Buffer.concat([cipher.update(JSON.stringify(paid)),cipher.final(),cipher.getAuthTag()]);
  const envelope={event_type:"TRANSACTION.SUCCESS",resource_type:"encrypt-resource",
    resource:{original_type:"transaction",algorithm:"AEAD_AES_256_GCM",nonce,ciphertext:ciphertext.toString("base64")}};
  const callback=paymentCallback({platform:{...platformKey,apiV3Key},now,enqueue:open().host.enqueue});
  assert.equal((await callback("payment",{body:{ParsedContent:paid}})).status,500);
  const packet=signed(envelope,now());
  assert.equal((await callback("refund",packet)).status,500);
  ciphertext[0]^=1;
  envelope.resource.ciphertext=ciphertext.toString("base64");
  assert.equal((await callback("payment",signed(envelope,now()))).status,500);
  assert(row.next>now());
  assert.equal((await callback("payment",packet)).status,200);
  assert.equal(row.next,now());
  assert.equal(row.status,"pending");
  assert.equal((await open().host.recover()).state,"paid");
});

test("支付函数 HTTP 适配到订单端：四个操作保留原始签名，转换收银台参数后仍可验签",async()=>{
  const {policy,open,call,paid,returned,approval,now,row,opts}=fixture();
  const origin="https://api.mch.weixin.qq.com/v3";
  const jsapi=origin+"/pay/transactions/jsapi";
  const query=origin+"/pay/transactions/out-trade-no/"+policy.orderId+"?mchid="+policy.mchid;
  const refund=origin+"/refund/domestic/refunds",lookup=refund+"/"+approval.ref;
  const urls=[];
  const paymentNotifyUrl="https://example.invalid/pay",refundNotifyUrl="https://example.invalid/refund";
  let http;
  const sdk={createHttp:client=>{http=client;}};
  attachPaymentHttp(sdk,{policy:{...policy,paymentNotifyUrl,refundNotifyUrl},platformKey,now,
    allowOrder:openid=>openid===paid.payer.openid,
    allowRefund:(tx,ref)=>opts.approved&&tx===approval.transaction_id&&ref===approval.ref,
    allowRefundQuery:ref=>ref===row.refund?.out_refund_no,
    request:async(url,options)=>{
      urls.push(url);
      assert.equal(options.redirect,"error");
      assert.equal(options.method,[jsapi,refund].includes(url)?"POST":"GET");
      const data=url===jsapi?{prepay_id:"unit_test"}:url===query?paid:returned;
      const {raw,headers}=signed(data,now());
      if(opts.tampered)raw[0]^=1;
      return new Response(raw,{headers:{...headers,"unrelated-header":"ignore"}});
    }
  });
  const init=()=>({callFunction:async({data:{_action,...params}})=>{
    let result;
    if(_action==="wxpay_order"){
      result=await http.post(jsapi,{...params,appid:policy.appid,mchid:policy.mchid,notify_url:paymentNotifyUrl},{});
      result.data={appId:policy.appid,timeStamp:String(now()/1000),nonceStr:"nonce",signType:"RSA",
        package:"prepay_id="+result.data.prepay_id,paySign:"sdk"};
    }else if(_action==="wxpay_query_order_by_out_trade_no")result=await http.get(query,{});
    else if(_action==="wxpay_refund")result=await http.post(refund,{...params,notify_url:refundNotifyUrl},{});
    else if(_action==="wxpay_refund_query")result=await http.get(lookup,{});
    assert.equal(result.proof.headers["unrelated-header"],undefined);
    return {requestId:"sdk",result:{code:0,data:result}};
  }});
  const api=open({init});
  await assert.rejects(http.get(lookup,{}));
  await assert.rejects(http.get(query+"&other=1",{}));
  await assert.rejects(http.post(refund,{...approval,amount:{total:1,refund:1,currency:"CNY"}},{}));
  const result=await call("start",api);
  assert.equal(result.launch.package,"prepay_id=unit_test");
  assert.equal(result.launch.proof,undefined);
  opts.tampered=true;
  assert.equal((await call("check",api)).state,"checking");
  opts.tampered=false;
  assert.equal((await call("check",api)).state,"paid");
  opts.approved=true;
  assert.equal((await api.host.refund(approval)).state,"checking");
  opts.approved=false;
  assert.equal((await api.host.recheck()).state,"refunded");
  assert.deepEqual(urls,[jsapi,query,query,refund,lookup]);
  assert(!JSON.stringify(row).includes("proof"));
});
