import test from "node:test";
import assert from "node:assert/strict";
import {sha} from "./cloud_catalog.mjs";
import {run} from "./checkout_p5_cart_trial.cjs";

test("仅本人可建未付款原单，跨函数恢复、只读核查及两小时停用",async()=>{
  const start=Date.now(),env="cart-offline",appid="wx"+"1".repeat(16),owner=sha(appid+":"+env+":shopper");
  let time=start;
  const config={env,appid,start,owner,names:["part0"]};
  const docs=new Map();
  const collection=name=>{
    assert.equal(name,"checkout_p5_cart_trial01");
    return {doc:key=>({get:async()=>({data:structuredClone(docs.get(key)??null)}),
      set:async({data})=>docs.set(key,structuredClone(data))}),
      where:()=>({limit:()=>({get:async()=>({data:[...docs].filter(([,d])=>d.kind==="order")
        .map(([_id,d])=>({_id,...d}))})})})};
  };
  const database=()=>({collection,runTransaction:fn=>fn({collection})});
  const invoke=(role,event,user,hostEnv=env)=>run({...config,role},event,{environment:{WX_OPENID:user,WX_APPID:appid}},
    {database,getWXContext:()=>user?{ENV:env,APPID:appid,OPENID:user}:{},
      callFunction:async({name,data})=>{
        assert.equal(name,"checkoutP5CartPrivate01");
        return {requestID:"local",result:await invoke("private",{...data,userInfo:{},envName:env})};
      }},()=>time,hostEnv);
  const customer=event=>invoke("order",event,"shopper");
  const preview={action:"preview",lines:[{id:"p-"+"1".padStart(39,"0"),qty:2}]};
  const timer={Type:"Timer",TriggerName:"part0"};
  assert.ok((await invoke("order",preview,"other")).denied);
  assert.ok((await invoke("timer",timer,"shopper")).denied);
  assert.ok((await invoke("timer",timer,undefined,"other")).denied);
  assert.ok((await invoke("order",preview)).denied);
  assert.ok((await invoke("private",{_action:"cart_notice"})).denied);
  assert.ok((await customer({...preview,due:1})).denied);
  const meta={metadata:{source:"phone"},userInfo:{},envName:env};
  assert.ok((await invoke("order",{...preview,...meta},"other")).denied);
  for(const extra of [{envName:"other"},{openid:"shopper"},{amount:1},{_action:"cart_timer"},{key:"a".repeat(32)}])
    assert.ok((await customer({...preview,...meta,...extra})).denied);
  const {key,bill}=await customer({...preview,...meta});
  assert.equal(bill.due,9800);
  const order=await customer({action:"submit",key,...meta});
  assert.equal(order.order.status,"pending");
  assert.equal(order.paymentEnabled,false);
  assert.equal(order.launch,undefined);
  assert.deepEqual(await customer({action:"resolve",key,...meta}),order);
  assert.deepEqual(await customer({action:"submit",key}),order);
  assert.deepEqual(await invoke("timer",timer),{checked:1});
  assert.equal(docs.get("cart_trial_heartbeat").at,time);
  assert.equal([...docs.values()].find(d=>d.kind==="order").value.attempted,false);
  assert.ok(!JSON.stringify([...docs.values()]).includes("shopper"));
  const before=structuredClone(docs);
  time=start+7200000;
  assert.ok((await invoke("timer",timer)).expired);
  assert.ok((await customer(preview)).expired);
  assert.deepEqual(docs,before);
});
