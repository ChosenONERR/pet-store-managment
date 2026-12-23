const {caller}=require("./shelf_caller.cjs");
const hash=s=>require("node:crypto").createHash("sha256").update(s).digest("hex");
exports.run=async(p,event,ctx,cloud)=>{
  const active=()=>Date.now()>=p.start&&Date.now()<p.start+7200000;
  const denied={denied:true};
  if(!active())return {state:"expired"};
  const tick=p.role==="pay";
  if(tick){
    if(event.Type!=="Timer"||!p.names.includes(event.TriggerName)||cloud.getWXContext()?.OPENID)return denied;
  }else if(p.role!=="order"||!p.owner||event.batch!==p.batch||!["status","start"].includes(event.op)||
    caller({...p,access:"members",members:[p.owner]},cloud,ctx)!==p.owner)return denied;
  const {gatewayStore}=await import("./checkout_p5_gateway_store.mjs");
  const {paymentGateway}=await import("./checkout_p5_gateway.mjs");
  const col=cloud.database().collection("checkout_p5_recovery05");
  const guard=()=>{if(!active())throw Error("expired")};
  const store=gatewayStore({where:q=>({
    get:()=>{guard();return col.where(q).get()},
    update:v=>{guard();return col.where(q).update(v)}
  })},{id:p.batch,batch:p.batch,buyer:p.buyer});
  const wire={_id:"wire"+p.batch,batch:p.batch};
  const tx=hash("test"+p.batch).slice(0,32),ref="R"+tx.slice(1);
  async function transport({path,data}){
    guard();
    const post=async (from,to)=>{
      guard();
      await col.where({...wire,phase:from}).update({data:{phase:to}});
      throw Error("simulated lost reply");
    };
    if(!tick&&path==="/wx-pay/wxpay_order"&&data.out_trade_no===p.batch&&data.amount.total===1)return post(0,1);
    if(!tick)throw Error();
    if(path==="/wx-pay/wxpay_refund"&&data.transaction_id===tx&&data.out_refund_no===ref&&data.amount.refund===1)return post(1,2);
    const w=(await col.where(wire).get()).data[0];
    const ids={out_trade_no:p.batch,transaction_id:tx};
    const amount={currency:"CNY",total:1,payer_total:1};
    let reply;
    if(w.phase===1&&path==="/wx-pay/wxpay_query_order_by_out_trade_no"&&data.out_trade_no===p.batch)
      reply={...ids,appid:"fake-app",mchid:"fake-shop",trade_state:"SUCCESS",trade_type:"JSAPI",
        payer:{openid:p.buyer},amount:{...amount,payer_currency:"CNY"}};
    else if(w.phase===2&&path==="/wx-pay/wxpay_refund_query"&&data.out_refund_no===ref)
      reply={...ids,out_refund_no:ref,refund_id:ref,status:"SUCCESS",amount:{...amount,refund:1,payer_refund:1}};
    else throw Error();
    return {statusCode:200,data:{code:0,data:reply}};
  }
  const api=paymentGateway({store,transport,enabled:active});
  if(tick){
    await api.recover();
    const r=await store.read();
    if(r.status==="paid"&&!r.review&&!r.refund&&r.transaction_id===tx)
      await api.refund({approved:true,ref,amount:1,transaction_id:tx});
  }else if(event.op==="start"){
    if(Date.now()>p.start+6900000)return {state:"late"};
    const r=await store.read();
    if(!r.attempted&&r.rev===0)await api.customer(p.buyer,"start");
  }
  const r=await store.read();
  return {state:r.review?"review":r.refund?.status==="refunded"?"done":r.status==="paid"?"refund":r.attempted?"payment":"ready"};
};
exports.main=async(event,context)=>{
  const cloud=require("wx-server-sdk");
  cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
  return exports.run(require("./policy.json"),event,context,cloud);
};
