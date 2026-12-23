// Private host boundary. Only the host knows the merchant SDK or performs I/O.
// Never call these methods inside a retryable database transaction.
import {createHash} from "node:crypto";
import {verifiedBody} from "./checkout_p5_wechat.mjs";
import {reconcilePayment} from "./checkout_p5_reconcile.mjs";

export function cartPayChannel({appid,mchid,env},payment,now){
  if(!payment)return null;
  const {platform,notifyUrl,exchange,enabled}=payment;
  if(payment.appid!==appid||payment.mchid!==mchid||payment.env!==env||
    typeof exchange!=="function"||typeof enabled!=="function"||
    typeof notifyUrl!=="string"||!/^https:\/\/[a-z0-9.-]+\/[a-zA-Z0-9/_-]+$/.test(notifyUrl)||
    !platform?.serial||platform.publicKey?.type!=="public"||
    platform.publicKey.asymmetricKeyType!=="rsa"||platform.publicKey.asymmetricKeyDetails?.modulusLength!==2048)
    throw Error("购物车支付通道未绑定");

  const subject=openid=>createHash("sha256").update([appid,env,openid].join(":")).digest("hex");
  async function request(action,body){
    const controller=new AbortController();
    let timer;
    try{
      const timeout=new Promise(resolve=>{
        timer=setTimeout(()=>{controller.abort();resolve(null);},4500);
      });
      const packet=await Promise.race([exchange(action,body,{signal:controller.signal}),timeout]);
      if(!packet||packet.status!==(action==="close"?204:200))return null;
      const data=verifiedBody(packet,platform,now());
      if(action==="close"||!data||typeof data!=="object"||Array.isArray(data))return null;
      return {data,launch:packet.launch};
    }catch{return null;}
    finally{clearTimeout(timer);}
  }

  return {
    enabled:()=>enabled()===true,
    async reportPickup(order,shipping){
      const reply=await request("query",{mchid,out_trade_no:order.out_trade_no});
      const data=reply?.data,openid=data?.payer?.openid;
      if(data?.trade_state!=="SUCCESS"||typeof openid!=="string"||!openid.trim()||
        reconcilePayment(order,{...data,payer:{openid:subject(openid)}},now()).action!=="unchanged"||
        shipping.enabled()!==true)return false;
      const desc=order.bill.lines.map(l=>l.name+" × "+l.qty+l.unit).join("、");
      const body={order_key:{order_number_type:2,transaction_id:order.transaction_id},
        delivery_mode:1,logistics_type:4,shipping_list:[{item_desc:Array.from(desc).slice(0,120).join("")}],
        upload_time:new Date(now()).toISOString(),payer:{openid}};
      const result=await shipping.post("/wxa/sec/order/upload_shipping_info",body,{signal:AbortSignal.timeout(4500)});
      return result?.errcode===0;
    },
    async refund({transaction_id,out_refund_no,amount}){
      return (await request("refund",{mchid,transaction_id,out_refund_no,amount}))?.data;
    },
    async refundQuery(out_refund_no){
      return (await request("refundQuery",{mchid,out_refund_no}))?.data;
    },
    async start(order,openid){
      if(enabled()!==true||order.until-now()<=65000||subject(openid)!==order.openid)return null;
      const reply=await request("prepay",{appid,mchid,out_trade_no:order.out_trade_no,
        description:"门店自提",payer:{openid},amount:{total:order.due,currency:"CNY"},
        time_expire:new Date(Math.floor(order.until/1000)*1000).toISOString().replace(".000Z","+00:00"),
        notify_url:notifyUrl});
      const prepay=reply?.data.prepay_id;
      const {appId,timeStamp,nonceStr,package:pkg,signType,paySign}=reply?.launch??{};
      if(enabled()!==true||now()>=order.until||appId!==appid||typeof prepay!=="string"||
        !/^[a-zA-Z0-9_-]{1,64}$/.test(prepay)||pkg!=="prepay_id="+prepay||signType!=="RSA"||
        typeof timeStamp!=="string"||!/^\d{10}$/.test(timeStamp)||Math.abs(now()/1000-Number(timeStamp))>300||
        typeof nonceStr!=="string"||!nonceStr||typeof paySign!=="string"||!paySign)return null;
      return {timeStamp,nonceStr,package:pkg,signType,paySign};
    },
    async query(out_trade_no){
      const reply=await request("query",{mchid,out_trade_no});
      if(!reply)return null;
      const data=reply.data;
      // Compare with the order's scope digest. Never store a raw WeChat identity.
      if(data.payer?.openid!=null){
        const value=data.payer.openid;
        data.payer={openid:typeof value==="string"&&value?subject(value):""};
      }
      return data;
    },
    async close(out_trade_no){
      // Acknowledgement (even signed) is never evidence to release a ticket.
      await request("close",{mchid,out_trade_no});
    }
  };
}
