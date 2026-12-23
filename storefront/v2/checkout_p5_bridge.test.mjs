import test from "node:test";
import assert from "node:assert/strict";
import {Readable} from "node:stream";
import {orderHandler,payHandler} from "./checkout_p5_bridge.cjs";

const batch=Date.now()-1000;
async function serve(raw,method="POST"){
  const req=Readable.from([Buffer.from(raw)]);
  req.method=method;
  const result={};
  await payHandler(batch,"test-env")(req,{writeHead:code=>result.code=code,end:value=>result.body=JSON.parse(value)});
  return result;
}
const event={op:"quote",batch};
test("Node gateway injects envName: accept only the configured environment, no other extra fields",async()=>{
  const data={batch,amount:8800,order:"mock-cat-02",currency:"CNY",probe:"a".repeat(32),envName:"test-env"};
  assert.equal((await serve(JSON.stringify(data))).body.status,"MATCH");
  for(const patch of [{envName:"another"},{envName:null},{route:"other"},{sessionToken:"test"}])
    assert.equal((await serve(JSON.stringify({...data,...patch}))).code,400);
});

test("serialized order and HTTP handlers verify fresh replies, repeat totals and reject a cent difference",async()=>{
  const probes=new Set();
  const order=orderHandler(batch,async args=>{
    assert.equal(args.name,"checkoutP5BridgePay");
    assert.equal(args.header["X-Tcb-Webfn"],"true");
    probes.add(args.data.probe);
    const {code,body}=await serve(JSON.stringify(args.data),args.method);
    assert.equal(code,200);
    return {result:body};
  });
  for(const op of ["quote","quote","mismatch"])
    assert.deepEqual(await order({op,batch}),{simulation:true,status:op==="quote"?"MATCH":"AMOUNT_REJECTED"});
  assert.equal(probes.size,3);
});

test("no caller-supplied amounts, routes, refund instructions or unknown batches",async()=>{
  let calls=0;
  const order=orderHandler(batch,()=>calls++);
  for(const bad of [null,{},{...event,amount:1},{...event,name:"other"},{...event,batch:1},{...event,op:"refund"}])
    assert.deepEqual(await order(bad),{denied:true});
  assert.equal(calls,0);
  assert.equal((await serve("{}")).code,400);
  assert.equal((await serve("{}","GET")).code,405);
  assert.equal((await serve("x".repeat(1025))).code,413);
});

test("fail closed on stale or mismatched replies and never relay underlying errors",async()=>{
  const order=orderHandler(batch,()=>{throw Error("private");});
  assert.deepEqual(await order(event),{unconfirmed:true,reason:"transport"});
  for(const patch of [{probe:"previous"},{batch:0},{simulation:false},{status:"AMOUNT_REJECTED"}]){
    const call=orderHandler(batch,({data})=>({result:{...data,simulation:true,status:"MATCH",...patch}}));
    assert.deepEqual(await call(event),{unconfirmed:true,reason:"response"});
  }
});

test("same server deadline applies to both ends and late replies",async t=>{
  t.mock.timers.enable({apis:["Date"],now:batch+7199999});
  let calls=0;
  const order=orderHandler(batch,({data})=>{
    calls++;
    t.mock.timers.tick(1);
    return {result:{...data,simulation:true,status:"MATCH"}};
  });
  assert.deepEqual(await order(event),{expired:true});
  assert.deepEqual(await order(event),{expired:true});
  assert.equal(calls,1);
  assert.equal((await serve("{}")).code,410);
});
