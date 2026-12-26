// Private candidate only. The shelf and start time come from the deployment,
// never from an event, a cart line, or a fresh clock on each cold start.
import {createHash} from "node:crypto";
import {cents,validateTerms} from "./checkout_coupons.mjs";
import {storePayment} from "./checkout_p5_store_access.mjs";

const sha=s=>createHash("sha256").update(s).digest("hex");
const skuDigest="c32edd58d7e92fec8d39a5813c13e8a9f9f8e29a12c1f45272fe56cfd83a63fb";
const denied={denied:true};

export function centPolicy(policy,shelf,start,campaignId=1){
  if(campaignId!==1&&campaignId!==2)throw Error("未批准的批次");
  const {raw,labels,updatedAt,revision}=shelf;
  const end=start+2*3600000;
  if(policy.collection!=="checkout_p5_cart_store01"||sha(raw)!==revision||policy.revision!==revision||
     updatedAt!==policy.updatedAt||!Number.isSafeInteger(updatedAt)||!Number.isSafeInteger(start)||
     !Number.isSafeInteger(policy.maxAge)||policy.maxAge>30*3600000||
     start<updatedAt||end>updatedAt+policy.maxAge)throw Error("须刷新并核对双端货架");
  const selected=JSON.parse(raw).rows.filter(row=>sha(row.id)===skuDigest);
  const p=selected[0];
  if(selected.length!==1||p.code!=="5003"||p.single!==true||(p.minimum??1)!==1||
     !Number.isSafeInteger(p.quantity)||p.quantity<1||
     !labels.some(l=>l.id===p.id&&/^t2_[A-Za-z0-9_-]{20}$/.test(l.scene))||
     cents(p.originalPrice)!==1400||cents(p.discountPrice)!==994)
    throw Error("验收规格、售价或库存变化，请重新核对");
  const min=cents(p.discountPrice);
  const terms={type:"minus",min,value:min-1,cap:0,limit:1,per:1,stack:false,show:true,
    start,end,useStart:start,useEnd:end};
  if(validateTerms(terms))throw Error("验收券时间无效");
  return {...policy,maxDue:1,returnValidCoupons:true,centSku:p.id,ticketCampaign:{id:campaignId,terms}};
}

// Only the deployed (client-denied) merchant host supplies the SDK and switches.
// A closed prepay window must not disable notifications, lookups or after-sales.
export function storeReceiver(host,{merchant,shelf,start,allowOrders,allowRefund,allowPickup,shipping}){
  const {pair,now=Date.now}=host;
  const policy=centPolicy(host.policy,shelf,start,host.triggerName==="StoreCheck02"?2:1);
  const {end}=policy.ticketCampaign.terms;
  const {raw}=shelf;
  const guest=actor=>actor!==policy.shopOwner&&sha(pair.identityBatch+actor)===pair.guest;
  const active=()=>allowOrders?.()===true&&now()>=start&&now()<end-16*60000&&merchant.enabled()===true;
  return async packet=>{
    const {request,_action}=packet??{};
    const customer=_action==="store_customer"&&request?._action==="cart_customer";
    const timer=_action==="store_timer"&&request?._action==="cart_timer";
    const notice=_action==="p5_notice";
    if(!customer&&!timer&&!notice)return denied;
    if(customer&&["startTickets","claimTicket"].includes(request.input?.action)&&!active())return denied;
    const refundByOwner=customer&&request.owner===policy.shopOwner&&
      ["refundOrder","refundReturned"].includes(request.input?.action);
    const channel={...merchant,enabled:active,async request(url,options){
      if(options.method==="POST"&&url.endsWith("/jsapi")){
        const b=JSON.parse(options.body);
        if(!customer||request.input?.action!=="submit"||!active()||!guest(request.owner)||
          b.payer.openid!==request.openid||b.amount.total!==1||b.amount.currency!=="CNY"||
          !(Date.parse(b.time_expire)<=end))throw Error("拒绝非验收付款");
      }
      if(options.method==="POST"&&url.endsWith("/domestic/refunds")){
        const b=JSON.parse(options.body);
        if(!refundByOwner||b.amount.total!==1||b.amount.refund!==1||b.amount.currency!=="CNY")
          throw Error("拒绝非验收退款");
        const {data}=await host.cloud.database({throwOnNotFound:false}).collection(policy.collection)
          .where({kind:"order","value.appid":policy.appid,"value.mchid":policy.mchid,
            "value.out_trade_no":request.input.orderId}).limit(2).get();
        const order=data[0]?.value;
        if(data.length!==1||!guest(order.openid)||order.due!==1||order.transaction_id!==b.transaction_id||
          order.refund?.out_refund_no!==b.out_refund_no||allowRefund?.()!==true)
          throw Error("原单不匹配");
      }
      return merchant.request(url,options);
    }};
    const handle=storePayment({...host,policy},{raw,merchant:channel,allowOrders:active,allowPickup,allowRefund,shipping});
    return handle(notice?{_action:"cart_notice",body:packet.body,headers:packet.headers}:request);
  };
}
