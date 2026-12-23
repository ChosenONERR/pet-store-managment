// Isolated simulated provider. Neither merchant endpoints nor real payment SDKs.
const {caller}=require("./shelf_caller.cjs");
const {createHash,randomBytes}=require("node:crypto");
const {isDeepStrictEqual}=require("node:util");
const hash=s=>createHash("sha256").update(s).digest("hex");
const denied={denied:true},expired={state:"expired"};
const mchid="fake-shop",table="checkout_p5_connector06",mock="checkoutP5ConnectorMock06";
const paths=["order","query_order_by_out_trade_no","refund","refund_query"];

exports.run=async(p,event,ctx,cloud)=>{
  const {batch,start,appid,buyer,role}=p;
  const active=()=>Number.isSafeInteger(start)&&Date.now()>=start&&Date.now()<start+7200000;
  if(!active())return expired;
  if(!event||!batch||!buyer||!appid)return denied;
  const wx=cloud.getWXContext();
  if(role==="order"){
    if(!p.owner||wx?.ENV!==p.env||event.batch!==batch||!["start","status"].includes(event.op)||
      ["amount","payer","openid","refund","buyer","nonce","path","approved"].some(k=>Object.hasOwn(event,k))||
      caller({...p,access:"members",members:[p.owner]},{getWXContext:()=>wx},ctx)!==p.owner||
      hash(batch+":"+p.owner)!==buyer)return denied;
  }else if(role==="pay"){
    if(event.Type!=="Timer"||!p.names.includes(event.TriggerName)||wx?.OPENID)return denied;
  }else if(role!=="mock"||event.batch!==batch||!Number.isInteger(event.step)||!paths[event.step]||
    !/^[a-f0-9]{32}$/.test(event.nonce)||!Number.isSafeInteger(event.seq))return denied;

  const db=cloud.database().collection(table);
  const guard=()=>{if(!active())throw Error("expired")};
  const col={where:q=>({
    get:()=>{guard();return db.where(q).get()},
    update:v=>{guard();return db.where(q).update(v)}
  })};
  const wire={_id:"wire"+batch,batch};
  const readWire=async()=> (await col.where(wire).get()).data[0];
  const write=async(filter,data)=>(await col.where({...wire,...filter}).update({data})).stats.updated===1;
  const tx=hash("test"+batch).slice(0,32),ref="R"+tx.slice(1);
  const amount={total:1,currency:"CNY"},ids={out_trade_no:batch,transaction_id:tx};
  const results=[
    null,
    {...ids,appid,mchid,trade_state:"SUCCESS",trade_type:"JSAPI",payer:{openid:buyer},
      amount:{...amount,payer_total:1,payer_currency:"CNY"}},
    null,
    {...ids,out_refund_no:ref,refund_id:ref,status:"SUCCESS",
      amount:{...amount,payer_total:1,refund:1,payer_refund:1}}
  ];
  const phase=[0,1,1,2];
  if(role==="mock"){
    // The private function must consume an outstanding one-use handoff.
    const {step,nonce,seq}=event,w=await readWire();
    if(w.step!==step||w.seq!==seq||w.phase!==phase[step]||w.challenge!==hash(nonce)||!(Date.now()<w.expires))return denied;
    const receipt=hash(nonce+":"+JSON.stringify(results[step]));
    if(!await write({seq,step,phase:w.phase,challenge:w.challenge,expires:w.expires},
      {challenge:"",expires:0,receipt,phase:[1,1,2,2][step],seq:seq+1,
        ...(step===1?{verifiedPayment:true}:step===3?{verifiedRefund:true}:{})}))return denied;
    return {nonce,result:results[step]};
  }

  async function invokeVerified({method,path,data}){
    const step=paths.findIndex(s=>path==="/wx-pay/wxpay_"+s);
    if(method!=="POST"||step<0||(role==="order")!==(step===0))throw Error("route");
    const expected=[
      {out_trade_no:batch,description:"门店自提验收",amount,payer:{openid:wx?.OPENID}},
      {out_trade_no:batch},
      {transaction_id:tx,out_refund_no:ref,amount:{...amount,refund:1}},
      {out_refund_no:ref}
    ][step];
    if(!isDeepStrictEqual(data,expected))throw Error("scope");
    const w=await readWire(),seq=w.seq,nonce=randomBytes(16).toString("hex");
    if(w.phase!==phase[step]||!Number.isSafeInteger(seq)||w.expires>Date.now()||
      !await write({seq,phase:w.phase,...(w.challenge!==undefined?{challenge:w.challenge}:{})},
        {step,challenge:hash(nonce),expires:Math.min(start+7200000,Date.now()+8000)}))throw Error("handoff");
    guard();
    const {result:reply}=await cloud.callFunction({name:mock,data:{step,batch,seq,nonce}});
    const after=await readWire();
    if(reply?.nonce!==nonce||after.seq!==seq+1||after.challenge!==""||
       after.receipt!==hash(nonce+":"+JSON.stringify(results[step]))||
       !isDeepStrictEqual(reply.result,results[step]))throw Error("unverified");
    if(!reply.result)throw Error("simulated lost receipt");
    return {statusCode:200,data:{code:0,data:reply.result}};
  }

  const {gatewayStore}=await import("./checkout_p5_gateway_store.mjs");
  const store=gatewayStore(col,{id:batch,batch,buyer,appid,mchid});
  if(role==="pay"){
    const {paymentGateway}=await import("./checkout_p5_gateway.mjs");
    const ledger=paymentGateway({store,merchant:{appid,mchid},transport:invokeVerified,enabled:active});
    await ledger.recover();
    const r=await store.read();
    if(r.status==="paid"&&!r.review&&!r.refund&&r.transaction_id===tx)
      await ledger.refund({approved:true,ref,amount:1,transaction_id:tx});
  }else if(event.op==="start"){
    if(Date.now()>=start+6900000)return {state:"late"};
    const current=await store.read();
    if(!current.attempted&&current.rev===0){
      const {connectCheckout}=await import("./checkout_p5_connector.mjs");
      // Bind the real caller in memory only. All persisted keys use the batch alias.
      const collection={where:q=>{
        if(q.openid!==wx.OPENID)throw Error("owner");
        return col.where({...q,openid:buyer});
      }};
      const api=connectCheckout({policy:{...p,mchid,buyer:wx.OPENID,orderId:batch},collection,
        service:{appid,mchid,env:p.env,invokeVerified},allowOrder:active});
      await api.customer({getWXContext:()=>wx},ctx,{op:"start"});
    }
  }
  const r=await store.read();
  if(!active())return expired;
  return {state:r.review?"review":r.refund?.status==="refunded"?"done":r.status==="paid"?"refund":r.attempted?"payment":"ready"};
};
exports.main=async(event,context)=>{
  const cloud=require("wx-server-sdk");
  cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
  try{return await exports.run(require("./policy.json"),event,context,cloud);}
  catch{return {retry:true};}
};
