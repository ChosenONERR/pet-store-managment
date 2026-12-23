// Inject a private collection with one pre-seeded synthetic order per batch.
// Only mutable ledger fields can be written. No create, blind set or upsert.
export function gatewayStore(collection,{batch,id,buyer,appid="fake-app",mchid="fake-shop"}){
  if(![batch,id,buyer,appid,mchid].every(v=>typeof v==="string"&&/^[\w-]{1,64}$/.test(v)))
    throw Error("缺少固定验收范围");
  const scope={_id:id,batch,out_trade_no:id,openid:buyer,appid,mchid,due:1,currency:"CNY"};
  const fields=["rev","status","until","attempted","next","checks","transaction_id","confirmedAt","review"];
  function project(r){
    const data={};
    for(const key of fields)if(r[key]!==undefined)data[key]=r[key];
    if(r.refund){
      const {transaction_id,out_refund_no,amount,status,refund_id}=r.refund;
      data.refund={transaction_id,out_refund_no,amount,status,...(refund_id?{refund_id}:{})};
    }
    return data;
  }
  return {
    async read(){
      const {data}=await collection.where({...scope}).get();
      if(data.length!==1||!Number.isSafeInteger(data[0].until))throw Error("未找到本批锁单");
      return {...scope,...project(data[0])};
    },
    // A notification can only advance a persisted query, never rewrite amounts
    // or status. Race with a payment/refund check by matching its revision.
    async expedite(r,time){
      if(!Number.isSafeInteger(r.rev)||r.rev<0||!Number.isSafeInteger(r.rev+1)||
        !Number.isSafeInteger(time)||!Number.isSafeInteger(r.next)||r.next<=time)return false;
      const {rev,until,next}=r;
      const result=await collection.where({...scope,rev,until,next}).update({data:{rev:rev+1,next:time}});
      return result.stats.updated===1;
    },
    async replace(rev,next){
      if(!Number.isSafeInteger(rev)||!Number.isSafeInteger(rev+1)||next.rev!==rev+1||
        Object.keys(scope).some(k=>next[k]!==scope[k]))return false;
      const {until,...data}=project(next);
      if(!Number.isSafeInteger(until))return false;
      const result=await collection.where({...scope,rev,until}).update({data});
      return result.stats.updated===1;
    }
  };
}
