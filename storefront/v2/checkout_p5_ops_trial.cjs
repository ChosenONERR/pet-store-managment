const {createHash}=require("node:crypto");
const {caller}=require("./shelf_caller.cjs");
const sha=s=>createHash("sha256").update(s).digest("hex");
const hash=(...parts)=>sha(JSON.stringify(parts)).slice(0,32);
const collection="checkout_p5_cart_mall01",mchid="0000000006";
const denied={denied:true};
exports.run=async(p,event,context,cloud,now=Date.now)=>{
  const {appid,env,start,owner,identityBatch,guest}=p;
  const active=()=>Number.isSafeInteger(start)&&now()>=start&&now()<start+7180000;
  if(!active())return {expired:true};
  if(cloud.getWXContext().ENV!==env)return denied;
  const actor=caller({appid,env,access:"customers"},cloud,context);
  if(!actor||actor!==owner&&sha(identityBatch+actor)!==guest)return denied;
  if(event.action==="opsCatalog")return {products:require("./products.json"),until:start+7180000};
  const {action,offset,orderId,key,lines,campaignId,version}=event;
  if(["pauseCheckout","resumeCheckout"].includes(action)&&(!Number.isSafeInteger(version)||version<0||actor!==owner))return denied;
  if(!["pauseCheckout","resumeCheckout","myTickets","startTickets","pauseTickets","claimTicket","preview","submit","resolve","myOrders","shopOrders","confirmPickup","refundOrder","refundReturned"].includes(action))return denied;
  const input={action,offset,orderId,key,lines,campaignId,version};
  if(action==="preview"&&(!Array.isArray(lines)||!lines.length||lines.length>10||lines.some(l=>!/^p-\d{39}$/.test(l.id)||!Number.isInteger(l.qty)||l.qty<1||l.qty>9999)))return denied;
  if(["resolve","submit"].includes(action)&&!/^[a-f0-9]{32}$/.test(key))return denied;
  if(["confirmPickup","refundOrder","refundReturned"].includes(action)&&!/^[a-f0-9]{32}$/.test(orderId))return denied;
  if(action.endsWith("Orders")&&(!Number.isSafeInteger(offset)||offset<0||offset>1000))return denied;
  const bytes=Buffer.from(JSON.stringify(require("./catalog.json")));
  const terms={type:"minus",min:8000,value:1000,cap:0,limit:2,per:1,stack:true,show:true,start,end:start+7180000,useStart:start,useEnd:start+7180000};
  const policy={appid,env,collection,mchid,shopOwner:owner,members:[owner,actor],access:"members",ticketCampaign:{id:1,terms},
    returnValidCoupons:true,maxAge:7200000,maxDue:100000,revision:sha(bytes),updatedAt:start};
  const {cartOrderService}=await import("./checkout_p5_cart_order.mjs");
  const service=cartOrderService({policy,cloud,now,allowOrders:active,allowPickup:active,allowRefund:active,
    readCatalog:async()=>bytes,payment:{enabled:active,async query(id){
      const {data}=await cloud.database().collection(collection).doc(hash("order",hash(appid,mchid,env,actor),id)).get();
      const o=data.value;
      return {appid,mchid,out_trade_no:id,trade_state:"SUCCESS",trade_type:"JSAPI",transaction_id:"T"+id.slice(1),
        payer:{openid:actor},amount:{total:o.due,payer_total:o.due,currency:"CNY",payer_currency:"CNY"}};
    }}});
  return service.delegated({owner:actor,input});
};
exports.main=async(event,context)=>{
 try{
 const cloud=require("wx-server-sdk");cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
 return await exports.run(require("./policy.json"),event,context,cloud);
 }catch{return {unavailable:true}}
};
