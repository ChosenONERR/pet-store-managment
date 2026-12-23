// No order is bound by default. Only the server bootstrap can bind a private
// payment handler; the public notice relay cannot dispatch merchant actions.
import {createPublicKey} from "node:crypto";
import {createServer} from "node:http";
import {attachPaymentHttp,paymentCallback} from "./checkout_p5_pay_common.mjs";

const deny={status:403,body:{code:"DENIED"}};
const retry={status:500,body:{code:"FAIL",message:"通知暂未确认"}};
export function restrictedPayment(env,WxPay,bindNotice){
  const publicKey=env.wxPayPublicKey.replaceAll("\\n","\n");
  const platform={serial:env.wxPayPublicKeyId,publicKey:createPublicKey(publicKey),
    apiV3Key:Buffer.from(env.apiV3Key)};
  if(platform.apiV3Key.length!==32||!/^PUB_KEY_ID_/.test(platform.serial)||
    platform.publicKey.asymmetricKeyDetails?.modulusLength!==2048||
    platform.publicKey.asymmetricKeyType!=="rsa")throw Error("支付配置尚未确认");
  const sdk=new WxPay({appid:env.appId,mchid:env.merchantId,serial_no:env.merchantSerialNumber,
    key:env.apiV3Key,privateKey:env.privateKey,publicKey});
  attachPaymentHttp(sdk,{policy:null,platformKey:platform});
  const target=bindNotice?.({appid:env.appId,mchid:env.merchantId,
    platformKey:{serial:platform.serial,publicKey:platform.publicKey}});
  if(bindNotice&&(typeof target?.matches!=="function"||typeof target.enqueue!=="function"))
    throw Error("未绑定可信通知目标");
  const callback=paymentCallback({platform,enqueue:target?.enqueue,matches:target?.matches,now:target?.now});
  const payment=target?.bindPayment?.(sdk);
  const refund=target?.bindRefund?.(sdk);
  if(payment&&refund)throw Error("交易模式冲突");
  return async (path,raw,headers)=>{
    if(!Buffer.isBuffer(raw)||raw.length>256*1024)return deny;
    let data;
    try{data=JSON.parse(raw.toString("utf8"));}catch{return deny;}
    if(!data||typeof data!=="object"||Array.isArray(data))return deny;
    if(payment&&path==="/"&&["wxpay_order","wxpay_query_order_by_out_trade_no"].includes(data._action)){
      try{return await payment(data);}catch{return retry;}
    }
    if(refund&&path==="/"&&["wxpay_refund","wxpay_refund_query"].includes(data._action)){
      try{return await refund(data);}catch{return retry;}
    }
    if(data._action==="p5_notice"&&target){
      // The relay isn't trusted. Verify the exact signed bytes, not the SDK
      // wrapper (which can contain injected environment metadata).
      if(typeof data.body!=="string"||data.body.length>349528)return retry;
      raw=Buffer.from(data.body,"base64");
      if(raw.length>256*1024||raw.toString("base64")!==data.body)return retry;
      headers=data.headers;
      try{data=JSON.parse(raw.toString("utf8"));}catch{return retry;}
      if(!data||typeof data!=="object"||"_action" in data||!data.event_type)return retry;
    }
    if(data.ParsedContent||data.ParsedNotify||data.rawData)return retry;
    const kind=data.event_type==="TRANSACTION.SUCCESS"?"payment":
      /^REFUND\.(SUCCESS|ABNORMAL|CLOSED)$/.test(data.event_type)?"refund":null;
    if(kind)return callback(kind,{raw,headers});
    if(/\/(unifiedOrderTrigger|refundTrigger)$/.test(path)||
      ["unifiedOrderTrigger","refundTrigger"].includes(data._action))return retry;
    // Non-sensitive readiness response. Never reflect request data.
    if(!payment&&!refund&&data._action==="p5_locked_status"&&Object.keys(data).every(k=>["_action","envName"].includes(k)))
      return {status:200,body:{code:"P5_LOCKED",order:false,refund:false,query:false}};
    return deny;
  };
}

export function listen(env,WxPay,bindNotice){
  let handle;
  try{handle=restrictedPayment(env,WxPay,bindNotice);}catch{handle=async()=>retry;}
  createServer(async(req,res)=>{
    let result=deny;
    try{
      if(req.method==="POST"){
        const chunks=[];
        let size=0;
        for await(const chunk of req){
          if((size+=chunk.length)>256*1024)throw Error();
          chunks.push(chunk);
        }
        result=await handle(req.url.split("?")[0],Buffer.concat(chunks),req.headers);
      }
    }catch{result=retry;}
    res.writeHead(result.status,{"Content-Type":"application/json","Cache-Control":"no-store"});
    res.end(JSON.stringify(result.body));
  }).listen(9000,"0.0.0.0");
}
