// Offline peer for the mock merchant only. No HTTP listener, SDK or real keys.
// The payment channel accepts signed wire requests; only the test parent can
// advance the simulated clock and arrange payment/refund outcomes.
import {parentPort,workerData} from "node:worker_threads";
import {createCipheriv,generateKeyPairSync,randomBytes,sign,verify} from "node:crypto";
import {isDeepStrictEqual} from "node:util";

const {wire,merchantKey,apiV3Key,start}=workerData;
const platform=generateKeyPairSync("rsa",{modulusLength:2048});
const serial="MOCK_PLATFORM",ids={appid:"fake-app",mchid:"fake-shop"};
const transactions="/v3/pay/transactions/",refunds="/v3/refund/domestic/refunds";
const orders=new Map(),returns=new Map(),nonces=new Set();
const counts={prepay:0,transactions:0,refundRequests:0,refunds:0,queries:0,refundQueries:0};
let now=start;
const unique=()=>randomBytes(16).toString("hex");
const stamp=()=>String(Math.floor(now/1000));
function check(ok){
  if(!ok)throw Error("invalid mock request");
}
function signed(value){
  const raw=Buffer.from(value===null?"":JSON.stringify(value));
  const nonce=unique(),timestamp=stamp();
  const message=Buffer.concat([Buffer.from(timestamp+"\n"+nonce+"\n"),raw,Buffer.from("\n")]);
  return {status:value===null?204:200,raw,headers:{"Wechatpay-Serial":serial,
    "Wechatpay-Timestamp":timestamp,"Wechatpay-Nonce":nonce,
    "Wechatpay-Signature":sign("RSA-SHA256",message,platform.privateKey).toString("base64")}};
}
function notice(type,data){
  const nonce=randomBytes(6).toString("hex");
  const cipher=createCipheriv("aes-256-gcm",apiV3Key,nonce);
  cipher.setAAD(Buffer.from(type));
  const bytes=Buffer.concat([cipher.update(JSON.stringify(data)),cipher.final(),cipher.getAuthTag()]);
  const event_type=type==="transaction"?"TRANSACTION.SUCCESS":"REFUND."+data.refund_status;
  return signed({id:unique(),event_type,resource_type:"encrypt-resource",
    resource:{algorithm:"AEAD_AES_256_GCM",original_type:type,nonce,associated_data:type,ciphertext:bytes.toString("base64")}});
}
function handle({method,path,headers,raw}){
  const match=/^WECHATPAY2-SHA256-RSA2048 mchid="fake-shop",nonce_str="([a-f0-9]{32})",timestamp="(\d{10})",serial_no="123ABC",signature="([^"]+)"$/.exec(headers.Authorization);
  check(match && Math.abs(Number(match[2])-Number(stamp()))<=300 && !nonces.has(match[1]));
  const message=Buffer.concat([Buffer.from([method,path,match[2],match[1],""].join("\n")),raw,Buffer.from("\n")]);
  check(verify("RSA-SHA256",message,merchantKey,Buffer.from(match[3],"base64")));
  nonces.add(match[1]);
  const body=raw.length?JSON.parse(Buffer.from(raw).toString()):null;
  if(method==="POST" && path===transactions+"jsapi"){
    const id=body.out_trade_no,total=body.amount.total;
    check(body.appid===ids.appid && body.mchid===ids.mchid && /^[0-9a-f]{32}$/.test(id) &&
      ["buyer","second"].includes(body.payer.openid) && body.amount.currency==="CNY" && Number.isSafeInteger(total) &&
      total>0 && total<=10000 && Date.parse(body.time_expire)>now && body.notify_url==="https://example.invalid/simulation");
    counts.prepay++;
    const prior=orders.get(id);
    if(prior)check(prior.state==="NOTPAY" && isDeepStrictEqual(prior.body,body));
    else orders.set(id,{body,state:"NOTPAY",prepay_id:unique()});
    return signed({prepay_id:orders.get(id).prepay_id});
  }
  const orderPath=/^\/v3\/pay\/transactions\/out-trade-no\/([0-9a-f]{32})(\?mchid=fake-shop|\/close)$/.exec(path);
  if(orderPath){
    const id=orderPath[1],order=orders.get(id);
    check(order);
    if(method==="POST" && orderPath[2]==="/close"){
      check(body.mchid===ids.mchid && order.state==="NOTPAY");
      order.state="CLOSED";
      return signed(null);
    }
    check(method==="GET" && !body && orderPath[2]!=="/close");
    counts.queries++;
    return signed(order.paid??{...ids,out_trade_no:id,trade_state:order.state});
  }
  if(method==="POST" && path===refunds){
    const paid=[...orders.values()].find(o=>o.paid?.transaction_id===body.transaction_id)?.paid;
    const ref=body.out_refund_no;
    check(paid && body.notify_url==="https://example.invalid/simulation/refund" &&
      /^[a-zA-Z0-9_-]{2,64}$/.test(ref) && body.amount.currency==="CNY" &&
      body.amount.total===paid.amount.total && body.amount.refund===paid.amount.total);
    counts.refundRequests++;
    if(returns.has(ref))check(returns.get(ref).transaction_id===paid.transaction_id);
    else{
      check(![...returns.values()].some(r=>r.transaction_id===paid.transaction_id));
      returns.set(ref,{transaction_id:paid.transaction_id,out_trade_no:paid.out_trade_no,
        out_refund_no:ref,refund_id:unique(),status:"PROCESSING",
        amount:{...body.amount,payer_total:paid.amount.total,payer_refund:paid.amount.total}});
    }
    return signed(returns.get(ref));
  }
  check(method==="GET" && !body && path.startsWith(refunds+"/"));
  const record=returns.get(path.slice(refunds.length+1));
  check(record);
  counts.refundQueries++;
  return signed(record);
}

wire.on("message",({packet,reply})=>{
  try{reply.postMessage(handle(packet));}
  catch{reply.postMessage({status:403});}
  finally{reply.close();}
});

// Test fixture controls are never dispatched by the payment request handler.
parentPort.on("message",({op,id,at,patch,reply})=>{
  try{
    if(op==="counts")return reply.postMessage(counts);
    if(op==="advance"){
      check(Number.isSafeInteger(at)&&at>=now);
      now=at;
      return reply.postMessage(true);
    }
    if(op==="paid"){
      const order=orders.get(id);
      check(order && order.state!=="CLOSED");
      if(!order.paid){
        counts.transactions++;
        order.state="SUCCESS";
        const {amount,payer}=order.body;
        order.paid={...ids,out_trade_no:id,trade_state:"SUCCESS",trade_type:"JSAPI",
          transaction_id:unique(),payer,amount:{...amount,payer_total:amount.total,payer_currency:"CNY"}};
      }
      return reply.postMessage(notice("transaction",{...order.paid,...patch}));
    }
    check(op==="refunded");
    const record=returns.get(id);
    check(record);
    if(record.status!=="SUCCESS")counts.refunds++;
    record.status="SUCCESS";
    const {status,amount,...rest}=record;
    const {currency,...totals}=amount;
    reply.postMessage(notice("refund",{...rest,mchid:ids.mchid,refund_status:status,amount:totals,...patch}));
  }finally{reply.close();}
});
parentPort.postMessage({serial,publicKey:platform.publicKey});
