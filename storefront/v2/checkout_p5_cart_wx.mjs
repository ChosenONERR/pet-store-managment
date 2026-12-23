// CloudBase event adapter. The role and private target come only from the host.
import {requestField} from "./checkout_p5_cart_access.mjs";
const denied={denied:true};
const reserved=["_action","owner","openid","payer","appid","mchid","amount","due","price",
  "status","payment","refund","grant","cartRequest","transaction_id","out_trade_no",
  "refund_id","out_refund_no","allowRefund","refundAmount","pickedUpAt","returnValidCoupons"];

function project(event){
  const {action,envName}=event;
  const field=requestField(action);
  if(!Object.hasOwn(event,"action")||!field||
    reserved.some(key=>Object.hasOwn(event,key)))return null;
  if(!Object.hasOwn(event,field)||["key","lines","offset","orderId","campaignId","shopOwner","allowPickup"]
    .some(k=>k!==field&&Object.hasOwn(event,k)))return null;
  return {action,envName,[field]:event[field]};
}

export function wxEntry(role,bind,host){
  const {cloud,policy,privateName}=host;
  const runtime=host.runtimeEnv??process.env.TCB_ENV??process.env.SCF_NAMESPACE;
  if(!["order","timer","private"].includes(role)||!policy.env||runtime!==policy.env)
    throw Error("购物车云环境不匹配");
  if(role!=="private"&&!/^checkoutP5CartPrivate[a-zA-Z0-9_-]*$/.test(privateName))
    throw Error("未指定独立购物车私有函数");
  const handle=role==="private"?bind(host):bind({...host,forward:async cartRequest=>{
    const packet=await cloud.callFunction({name:privateName,data:{cartRequest}});
    return {...packet,requestId:packet.requestID??packet.requestId};
  }});
  return async(event,context)=>{
    if(!event||typeof event!=="object"||Array.isArray(event)||
      (event.envName!==undefined&&event.envName!==runtime))return denied;
    if(role==="order"){
      const request=project(event);
      return request?handle(request,context):denied;
    }
    const wx=cloud.getWXContext();
    if(wx?.ENV!==undefined&&wx.ENV!==runtime)return denied;
    if(role==="timer")return wx?.OPENID?denied:handle(event);
    if(event._action==="cart_notice"&&!Object.hasOwn(event,"cartRequest"))
      return handle({_action:"cart_notice",headers:event.headers,body:event.body});
    // Keep platform metadata outside the strict one-use handoff.
    if(!Object.hasOwn(event,"cartRequest")||Object.hasOwn(event,"_action"))return denied;
    if(!["cart_customer","cart_timer"].includes(event.cartRequest?._action))return denied;
    return handle(event.cartRequest);
  };
}
