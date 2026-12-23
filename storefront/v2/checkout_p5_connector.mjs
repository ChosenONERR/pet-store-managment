// Server-only, single pre-seeded trial order. No network or credential defaults.
// The host must supply a private service authenticated for this application and
// merchant. invokeVerified must reject unauthenticated responses before returning
// a pay-common envelope. Neither a client flag nor a 200 response proves origin.
import {createHash} from "node:crypto";
import {bindCheckout} from "./checkout_p5_binding.mjs";
import {paymentGateway,timedRequest} from "./checkout_p5_gateway.mjs";
import {gatewayStore} from "./checkout_p5_gateway_store.mjs";

export function connectCheckout({policy,collection,service,verifyForward,
  allowOrder=()=>false,allowRefund=()=>false,now=Date.now}){
  const {appid,env,mchid,batch,orderId,owner,buyer}=policy;
  if(![appid,env,mchid].every(x=>typeof x==="string"&&x.trim())||
    service?.appid!==appid||service.env!==env||service.mchid!==mchid||
    typeof service.invokeVerified!=="function"||
    createHash("sha256").update([appid,env,buyer].join(":")).digest("hex")!==owner)
    throw Error("验收身份或支付通道不匹配");

  const store=gatewayStore(collection,{batch,id:orderId,buyer,appid,mchid});
  const transport=service.invokeVerified.bind(service);
  const ledger=paymentGateway({store,merchant:{appid,mchid},transport,enabled:allowRefund,now});
  const channel={
    verifyForward,
    async openBoundSession(){
      if(allowOrder()!==true)return null;
      return {appid,env,mchid,orderId,openid:buyer,async start(request){
        if(allowOrder()!==true)return null;
        // Only the server-selected buyer, checked against the current WX invocation.
        const packet=await timedRequest(transport,{...request,data:{...request.data,payer:{openid:buyer}}});
        return allowOrder()===true?packet:null;
      }};
    }
  };
  const bound=bindCheckout({policy,store,channel,now,checkOrder:openid=>ledger.customer(openid,"check")});
  // Only customer may be wired to the mini program. No event-based method dispatch.
  return {customer:bound.customer,host:{callback:bound.callback,refund:ledger.refund,recover:ledger.recover}};
}
