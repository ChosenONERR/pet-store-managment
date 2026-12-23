// For a dedicated server-only pay-common instance, never the mini program.
// wechatpay-node-v3@2.2.1 drops the original bytes and headers by default.
// Preserve them across its prepay_id -> launch parameters conversion.
import {verifiedBody,verifiedNotice,verifiedRefundNotice} from "./checkout_p5_wechat.mjs";

const origin="https://api.mch.weixin.qq.com";
const orderPath="/v3/pay/transactions/jsapi",refundPath="/v3/refund/domestic/refunds";
const fail=()=>{throw Error("微信支付应答未确认");};

export function attachPaymentHttp(sdk,{platformKey,policy,allowOrder=()=>false,
  allowRefund=()=>false,allowRefundQuery=()=>false,request=fetch,now=Date.now}){
  // No host-approved lock: also block reads, including SDK certificate lookups.
  if(policy===null){
    sdk.createHttp({get:fail,post:fail});
    return;
  }
  const {orderId,mchid,appid,until}=policy;
  if(!/^[a-f0-9]{32}$/.test(orderId)||!/^\d{10}$/.test(mchid)||!/^wx[a-f0-9]{16}$/.test(appid)||
    !Number.isSafeInteger(until)||!platformKey?.serial||platformKey.publicKey?.type!=="public"||
    platformKey.publicKey.asymmetricKeyType!=="rsa"||platformKey.publicKey.asymmetricKeyDetails?.modulusLength!==2048)fail();

  async function exchange(url,method,params,headers){
    try{
      const res=await request(url,{method,headers,redirect:"error",signal:AbortSignal.timeout(3800),
        ...(method==="POST"?{body:JSON.stringify(params)}:{})});
      if(res.status!==200){await res.body?.cancel();fail();}
      let length=0;
      const pieces=[];
      for await(const chunk of res.body){
        length+=chunk.length;
        if(length>256*1024)fail();
        pieces.push(chunk);
      }
      const raw=Buffer.concat(pieces);
      const signed={};
      for(const field of ["timestamp","nonce","serial","signature","signature-type"]){
        const key="wechatpay-"+field,value=res.headers.get(key);
        if(value!==null)signed[key]=value;
      }
      const data=verifiedBody({raw,headers:signed},platformKey,now());
      if(!data||typeof data!=="object"||Array.isArray(data))fail();
      return {status:200,data,proof:{headers:signed,body:raw.toString("base64")}};
    }catch{fail();}
  }

  sdk.createHttp({
    async get(url,headers){
      const prefix=origin+refundPath+"/";
      if(policy.refundOnly&&!url.startsWith(prefix))fail();
      if(url!==origin+"/v3/pay/transactions/out-trade-no/"+orderId+"?mchid="+mchid&&
        !(url.startsWith(prefix)&&/^[A-Za-z0-9_-]{6,32}$/.test(url.slice(prefix.length))&&
          await allowRefundQuery(url.slice(prefix.length))===true))fail();
      return exchange(url,"GET",null,headers);
    },
    async post(url,params,headers){
      if(params?.amount?.total!==1||params.amount.currency!=="CNY"||
        typeof params.notify_url!=="string"||!params.notify_url.startsWith("https://"))fail();
      if(url===origin+orderPath){
        if(params.appid!==appid||params.mchid!==mchid||params.out_trade_no!==orderId||
          params.notify_url!==policy.paymentNotifyUrl||!params.payer?.openid||
          Date.parse(params.time_expire)!==Math.floor(until/1000)*1000||
          await allowOrder(params.payer.openid)!==true||until-now()<=65000||until-now()>900000)fail();
      }else if(url===origin+refundPath){
        if(params.notify_url!==policy.refundNotifyUrl||params.amount.refund!==1||
          Object.keys(params).some(k=>!["transaction_id","out_refund_no","amount","notify_url"].includes(k))||
          Object.keys(params.amount).some(k=>!["total","refund","currency"].includes(k))||
          !params.transaction_id||!params.out_refund_no||params.out_trade_no!=null||
          await allowRefund(params.transaction_id,params.out_refund_no)!==true)fail();
      }else fail();
      return exchange(url,"POST",params,headers);
    }
  });
}

// Await this instead of fire-and-forget orderService hooks. The authenticated
// server bridge must acknowledge a durable queue update before replying SUCCESS.
// ParsedContent alone is NOT proof of origin. Raw mode requires original bytes.
export function paymentCallback({enqueue,verifyForward,platform,matches,now=Date.now}){
  return async (kind,packet)=>{
    let timer;
    try{
      if(typeof enqueue!=="function"||(kind!=="payment"&&kind!=="refund"))fail();
      const notice=Buffer.isBuffer(packet?.raw)&&!packet.body?.ParsedContent
        ?(kind==="payment"?verifiedNotice:verifiedRefundNotice)(packet,platform,now())
        :await verifyForward?.(kind,packet);
      if(!notice||(matches&&matches(kind,notice)!==true))fail();
      const {out_trade_no,mchid,appid,transaction_id,out_refund_no,refund_id,refund_status}=notice;
      if(kind==="payment"?notice.trade_state!=="SUCCESS":
        !refund_id||!out_refund_no||!["SUCCESS","CLOSED","ABNORMAL"].includes(notice.refund_status))fail();
      const hint=kind==="payment"?{out_trade_no,mchid,appid,transaction_id}:
        {out_trade_no,mchid,transaction_id,out_refund_no,refund_id,refund_status};
      // Leave room for transport inside WeChat's five-second response window.
      // A late CAS may still finish; a retry will re-read the same order.
      const timeout=new Promise(resolve=>{timer=setTimeout(()=>resolve(false),3500);});
      if(await Promise.race([enqueue(kind,hint),timeout])!==true)fail();
      return {status:200,body:{code:"SUCCESS",message:"成功"}};
    }catch{
      return {status:500,body:{code:"FAIL",message:"通知暂未确认"}};
    }finally{clearTimeout(timer);}
  };
}
