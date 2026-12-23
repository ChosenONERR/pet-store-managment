import test from "node:test";
import assert from "node:assert/strict";
import {gatewayStore} from "./checkout_p5_gateway_store.mjs";
import {paymentGateway} from "./checkout_p5_gateway.mjs";

function fixture(){
  let now=1000;
  const key={batch:"trial",id:"order001",buyer:"buyer"};
  const ids={appid:"fake-app",mchid:"fake-shop",out_trade_no:key.id};
  const row={...ids,_id:key.id,batch:key.batch,openid:key.buyer,due:1,currency:"CNY",
    status:"pending",until:1000000,rev:0};
  const collection={where(filter){
    const match=()=>Object.keys(filter).every(k=>filter[k]===row[k]);
    return {get:async()=>({data:match()?[structuredClone(row)]:[]}),
      update:async({data})=>{
        if(!match())return {stats:{updated:0}};
        Object.assign(row,structuredClone(data));
        return {stats:{updated:1}};
      }};
  }};
  const paths=[],mode={};
  const tx={transaction_id:"tx000123",out_trade_no:key.id};
  async function transport({path,data}){
    paths.push(path);
    const amount={total:1,payer_total:1,currency:"CNY"};
    let reply;
    if(mode.offline)throw Error();
    if(path.endsWith("query_order_by_out_trade_no"))
      reply={...ids,...tx,trade_state:"SUCCESS",trade_type:"JSAPI",payer:{openid:key.buyer},
        amount:{...amount,payer_currency:"CNY"}};
    else if(path.endsWith("refund_query"))
      reply={...tx,out_refund_no:data.out_refund_no,refund_id:"rf0001",status:"SUCCESS",
        amount:{...amount,refund:1,payer_refund:1}};
    else throw Error("lost acknowledgement");
    return {statusCode:200,data:{code:0,data:reply}};
  }
  const store=()=>gatewayStore(collection,key);
  const open=()=>paymentGateway({store:store(),transport,now:()=>now,enabled:()=>!mode.stop});
  return {row,paths,mode,store,open,due:()=>now=row.next};
}

test("跨实例付款和退款丢回执：每轮仅一个补查，停收后仍恢复",async()=>{
  const {open,paths,row,mode,due}=fixture();
  await Promise.all([open().customer("buyer","start"),open().customer("buyer","start")]);
  assert.equal(row.attempted,true);
  assert.equal((await open().recover()).state,"idle");
  mode.stop=true;
  due();
  await Promise.all([open().recover(),open().recover()]);
  assert.equal(row.status,"paid");
  mode.stop=false;
  const approval={transaction_id:row.transaction_id,approved:true,amount:1,ref:"refund01"};
  await Promise.all([open().refund(approval),open().refund(approval)]);
  mode.stop=true;
  due();
  await Promise.all([open().recover(),open().recover()]);
  assert.equal(row.refund.status,"refunded");
  assert.equal(row.next,null);
  assert.equal((await open().recover()).state,"idle");
  assert.deepEqual(paths,["/wx-pay/wxpay_order","/wx-pay/wxpay_query_order_by_out_trade_no",
    "/wx-pay/wxpay_refund","/wx-pay/wxpay_refund_query"]);
});

test("持续离线有界退避并转人工，不假定成功或再发付款",async()=>{
  const {open,paths,row,mode,due}=fixture();
  mode.offline=true;
  await open().customer("buyer","start");
  for(let i=0;i<13;i++){
    due();
    await open().recover();
    assert.equal((await open().recover()).state,"idle");
  }
  assert.equal(row.review,true);
  assert.equal(row.status,"pending");
  assert.equal(paths.length,13);
  assert.equal(paths.filter(p=>p.endsWith("wxpay_order")).length,1);
});

test("拒绝跨批或篡改金额，忽略非账本字段",async()=>{
  const {store,row}=fixture();
  const copy=await store().read();
  assert.equal(await store().replace(0,{...copy,rev:1,due:2}),false);
  assert.equal(await store().replace(0,{...copy,rev:1,paySign:"ignored"}),true);
  assert(!Object.hasOwn(row,"paySign"));
  row.batch="other";
  await assert.rejects(store().read());
});
