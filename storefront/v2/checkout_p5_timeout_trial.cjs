const {createHash}=require("node:crypto");
const {caller}=require("./shelf_caller.cjs");
const sha=s=>createHash("sha256").update(s).digest("hex");
const hash=(...parts)=>sha(JSON.stringify(parts)).slice(0,32);
const collection="checkout_p5_cart_timeout01",mchid="0000000000";
const denied={denied:true};
exports.run=async(p,event,context,cloud,now=Date.now)=>{
  const {appid,env,start,owner,identityBatch,guest}=p;
  const active=()=>Number.isSafeInteger(start)&&now()>=start&&now()<start+7180000;
  if(!active())return {expired:true};
  if(cloud.getWXContext().ENV!==env)return denied;
  const actor=caller({appid,env,access:"customers"},cloud,context);
  if(!actor||actor!==owner&&sha(identityBatch+actor)!==guest)return denied;
  const buyer=sha("trial:"+guest);
  const {action,offset,orderId}=event;
  const manualId=hash(start,"manual"),autoId=hash(start,"auto");
  if(action==="recheckPayment"){
    if(actor!==owner||orderId!==manualId)return denied;
  }else if(!(action==="myOrders"||action==="shopOrders"&&actor===owner)||offset!==0)return denied;
  const policy={appid,env,collection,mchid,shopOwner:owner,members:[buyer,owner],access:"members",
    returnValidCoupons:true,maxAge:7200000,maxDue:9800,revision:sha("trial"),updatedAt:start};
  const {cartOrderService}=await import("./checkout_p5_cart_order.mjs");
  const service=cartOrderService({policy,cloud,now,payment:{},readCatalog:async()=>{throw Error()}});
  if(action!=="recheckPayment")await cloud.database({throwOnNotFound:false}).runTransaction(async tx=>{
    const col=tx.collection(collection);
    const marker=col.doc(hash(start,"init"));
    if((await marker.get()).data)return;
    if(!active())throw Error();
    const write=(scope,kind,key,value)=>col.doc(hash(kind,scope,key)).set({data:{scope,kind,key,value}});
    const created=now(),scope=hash(appid,mchid,env,buyer);
    const terms={type:"minus",min:8000,value:1000,cap:0,limit:1,per:1,stack:true,show:true,
      start,end:start+7200000,useStart:start,useEnd:start+7200000};
    await write(scope,"wallet",buyer,[{id:"trial",owner:buyer,terms,status:"held",orderId:autoId}]);
    for(const id of [autoId,manualId]){
      const manual=id===manualId,slot=hash(id),key=hash(slot),due=manual?9800:8800;
      const bill={original:9800,subtotal:9800,due,revision:policy.revision,discounts:manual?[]:[{id:"trial",label:"满80减10",saved:1000}],
        lines:[{id:"sample",name:manual?"异常单 · 店主补查":"超时单 · 自动放券",spec:"模拟不交付",code:"9002",unit:"袋",price:4900,qty:2}]};
      await write(scope,"draft",key,{slot,orderId:id});
      await write(scope,"order",id,{appid,mchid,openid:buyer,out_trade_no:id,slot,bill,due,currency:"CNY",
        createdAt:manual?created-1800000:created,status:"pending",attempted:true,checkoutKey:key,
        until:manual?created-1000:created+60000,attempts:manual?24:0,needsAttention:manual,next:manual?null:created+60000});
    }
    await marker.set({data:{kind:"initialized"}});
  });
  if(!active())return {expired:true};
  if(action!=="recheckPayment")await service.recover(buyer,hash(hash(autoId)));
  const result=await service.delegated({owner:actor===owner?owner:buyer,input:{action,offset,orderId}});
  const auto=result.orders?.find(o=>o.id===autoId);
  if(auto?.status==="closed"){
    const {quote}=await import("./checkout_coupons.mjs");
    const key=hash("wallet",hash(appid,mchid,env,buyer),buyer);
    const {data}=await cloud.database().collection(collection).doc(key).get();
    const coupons=data.value.filter(t=>t.status==="available"&&t.owner===buyer)
      .map(t=>({...t.terms,id:t.id,tickets:[{user:buyer}]}));
    auto.trialDue=quote(9800,coupons,buyer,now()).due;
  }
  return result;
};
exports.main=async(event,context)=>{
  try{
    const cloud=require("wx-server-sdk");
    cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
    return await exports.run(require("./policy.json"),event,context,cloud);
  }catch{return {unavailable:true};}
};
