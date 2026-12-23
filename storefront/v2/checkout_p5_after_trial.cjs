const {createHash}=require("node:crypto");
const {caller}=require("./shelf_caller.cjs");
const sha=s=>createHash("sha256").update(s).digest("hex");
const hash=(...parts)=>sha(JSON.stringify(parts)).slice(0,32);
const collection="checkout_p5_cart_after01",mchid="0000000000";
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
  const paidId=hash(start,"paid");
  if(action==="refundOrder"){
    if(actor!==owner||orderId!==paidId)return denied;
  }else if(!(action==="myOrders"||action==="shopOrders"&&actor===owner)||offset!==0)return denied;
  const policy={appid,env,collection,mchid,shopOwner:owner,members:[buyer,owner],access:"members",
    returnValidCoupons:true,maxAge:7200000,maxDue:9800,revision:sha("trial"),updatedAt:start};
  const {cartOrderService}=await import("./checkout_p5_cart_order.mjs");
  const service=cartOrderService({policy,cloud,now,allowRefund:active,payment:{paidId},readCatalog:async()=>{throw Error()}});
  if(action!=="refundOrder")await cloud.database({throwOnNotFound:false}).runTransaction(async tx=>{
    const col=tx.collection(collection);
    const marker=col.doc(hash(start,"init"));
    if((await marker.get()).data)return;
    if(!active())throw Error();
    const write=(scope,kind,key,value)=>col.doc(hash(kind,scope,key)).set({data:{scope,kind,key,value}});
    for(const paid of [true]){
      const user=paid?buyer:owner,scope=hash(appid,mchid,env,user);
      const id=paid?paidId:hash(start,"pending"),slot=hash(id),key=hash(slot),transaction="TEST"+id;
      const bill={original:9800,subtotal:9800,due:8800,revision:policy.revision,discounts:[{id:"trial",label:"满80减10",saved:1000}],
        lines:[{id:"sample",name:"测试猫粮（不交付）",spec:"1.5kg",code:"9002",unit:"袋",price:4900,qty:2}]};
      const o={appid,mchid,openid:user,out_trade_no:id,slot,bill,due:8800,currency:"CNY",createdAt:start,
        status:paid?"paid":"pending",attempted:paid,until:start+7200000};
      if(paid){
        Object.assign(o,{checkoutKey:key,transaction_id:transaction,confirmation:{transaction,
          orderId:id,payer:user,amount:8800,currency:"CNY",confirmedAt:start}});
        const terms={type:"minus",min:8000,value:1000,cap:0,limit:1,per:1,stack:true,show:true,
          start,end:start+7200000,useStart:start,useEnd:start+7200000};
        await write(scope,"wallet",buyer,[{id:"trial",owner:buyer,terms,status:"redeemed",orderId:id}]);
        await write(scope,"draft",key,{slot,orderId:id});
        await write(hash(mchid,env),"transaction",transaction,{appid,orderId:id,owner:user,amount:8800});
      }
      await write(scope,"order",id,o);
    }
    await marker.set({data:{kind:"initialized"}});
  });
  if(!active())return {expired:true};
  const result=await service.delegated({owner:actor===owner?owner:buyer,input:{action,offset,orderId}});
  if(actor!==owner&&result.orders?.[0]?.status==="refunded"){
    const {quote}=await import("./checkout_coupons.mjs");
    const key=hash("wallet",hash(appid,mchid,env,buyer),buyer);
    const {data}=await cloud.database().collection(collection).doc(key).get();
    const coupons=data.value.filter(t=>t.status==="available"&&t.owner===buyer)
      .map(t=>({...t.terms,id:t.id,tickets:[{user:buyer}]}));
    result.orders[0].trialDue=quote(9800,coupons,buyer,now()).due;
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
