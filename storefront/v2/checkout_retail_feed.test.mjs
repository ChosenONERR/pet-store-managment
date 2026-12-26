import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {registerHooks} from "node:module";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";

const url=new URL("./checkout_retail_feed.mjs",import.meta.url);
const hash=parts=>createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0,32);
const appid="wx"+"0".repeat(16),mchid="1234567890",env="offline-retail";
const owner="a".repeat(64),buyer="b".repeat(64),collection="checkout_p5_cart_store01";
const pair={appid,env,owner};
const cfg={live:true,pair,policy:{appid,mchid,env,collection,shopOwner:owner,edition:"retail01",
  access:"customers",audience:"customers",maxDue:999999999,returnValidCoupons:true}};
const ledger=hash([mchid,env]),scope=hash([appid,mchid,env,buyer]);
const at=1800000000000;
const sku=n=>"p-"+String(n).padStart(39,"0");
const ticket=n=>"campaign-"+hash([appid,n]);
const doc=(kind,key,value,s=ledger)=>({_id:hash([kind,s,key]),kind,key,scope:s,value});
const orderId=n=>hash(["order",n]);

// Mirror cart_order records(), settlement and cart_refund.settleRefund.
// Include unrelated private fields to detect accidental spreading.
function sale(n,{confirmedAt=at,discount=0,campaign=3,pickup=false,refund,price=500,qty=2}={}){
  const id=orderId(n),transaction="tx-"+n,subtotal=qty*price,due=subtotal-discount;
  const discounts=discount?[{id:ticket(campaign),saved:discount,label:"ignored"}]:[];
  const line={id:sku(n),code:"KW0012",name:"合成猫粮",spec:"1kg",unit:"袋",qty,price,brand:"ignored"};
  const o={out_trade_no:id,appid,mchid,openid:buyer,status:"paid",currency:"CNY",due,transaction_id:transaction,
    bill:{due,subtotal,lines:[line],discounts},slot:hash([id]),attempted:true,
    confirmation:{confirmedAt,transaction,orderId:id,payer:buyer,amount:due,currency:"CNY"}};
  const docs=[doc("order",id,o,scope),doc("transaction",transaction,{appid,owner:buyer,orderId:id,amount:due})];
  if(pickup)o.pickup={by:owner,at:confirmedAt+1};
  if(refund){
    const ref=hash(["ref",n]),key="refund-"+n;
    o.refund={status:refund,orderId:id,by:owner,requestedAt:confirmedAt+2,afterPickup:pickup,
      transaction_id:transaction,out_refund_no:ref,amount:due,refund_id:key,checks:1};
    if(refund==="refunded"){
      o.refund.confirmedAt=confirmedAt+3;
      docs.push(doc("refund",key,{orderId:id,owner:buyer,amount:due,ref,confirmedAt:confirmedAt+3,
        returned:discounts.map(d=>d.id),expired:[]}));
    }
  }
  return docs;
}
const trials=()=>[doc("trial",appid,{orderId:orderId(1)}),doc("trial",appid+":pickup02",{orderId:orderId(2)})];

// Replace only the feed's two I/O imports, including in the CLI subprocess.
function intercept(registerHooks,feed){
  registerHooks({resolve(specifier,context,next){
    if(context.parentURL===feed){
      const source=specifier==="node:fs/promises"?"export const readFile=globalThis.fakeRetail.readFile":
        specifier==="./checkout_p5_store_db.mjs"?"export const storeCloud=globalThis.fakeRetail.storeCloud":null;
      if(source)return {url:"data:text/javascript,"+encodeURIComponent(source),shortCircuit:true};
    }
    return next(specifier,context);
  }});
}
function matches(row,filter){
  return Object.entries(filter).every(([path,test])=>{
    if(path==="$or")return test.some(f=>matches(row,f));
    const v=path.split(".").reduce((a,k)=>a?.[k],row);
    if(test.$in)return test.$in.includes(v);
    if(test.$gt!==undefined)return v>test.$gt;
    if(test.$gte!==undefined)return v>=test.$gte;
    return v===test;
  });
}
function project(row,fields){
  const tree={};
  for(const path of Object.keys(fields)){
    let node=tree;
    for(const k of path.split("."))node=node[k]??={};
  }
  function pick(value,node){
    if(!Object.keys(node).length||value==null||typeof value!=="object")return value;
    if(Array.isArray(value))return value.map(v=>pick(v,node));
    return Object.fromEntries(Object.keys(node).filter(k=>Object.hasOwn(value,k)).map(k=>[k,pick(value[k],node[k])]));
  }
  return pick(row,tree);
}
let docs=[],calls=[],starts=0,reads=0,fail=false;
globalThis.fakeRetail={
  async readFile(path){
    assert.equal(path,"outputs/checkout_store_retail01/open01/order/policy.json");
    reads++;
    return JSON.stringify(cfg);
  },
  async storeCloud(){
    starts++;
    return {table:collection,pair,async db(command,type){
      calls.push({command,type});
      if(fail)throw Error("ignored "+buyer);
      const rows=docs.filter(d=>matches(d,command.filter))
        .sort((a,b)=>a._id<b._id?-1:1).slice(0,command.limit).map(d=>project(d,command.projection));
      return JSON.parse(JSON.stringify(rows,(_,v)=>typeof v!=="number"?v:
        v>1e12?{$numberLong:String(v)}:v<10?{$numberInt:String(v)}:{$numberDouble:v+".0"}));
    }};
  }
};
intercept(registerHooks,url.href);
const {readRetailOrders}=await import(url);
const stopped={message:"零售订单读取或凭证核对失败"};

test("idle watcher reuses initialization; exactly one server-filtered QUERY per poll",async()=>{
  assert.equal(starts+reads,0);
  docs=[...sale(4),...sale(5,{pickup:true,refund:"refunded"})];
  const since=at+4;
  for(let n=0;n<3;n++)assert.deepEqual((await readRetailOrders({since})).orders,[]);
  assert.deepEqual([starts,reads,calls.length],[1,1,3]);
  for(const {command,type} of calls){
    assert.equal(type,"QUERY");
    assert.equal(command.find,collection);
    assert.deepEqual(command.filter,{kind:"order","value.appid":appid,"value.mchid":mchid,"value.status":"paid",
      $or:[{"value.confirmation.confirmedAt":{$gte:since}},{"value.refund.confirmedAt":{$gte:since}}]});
    assert.equal(command.projection["value.bill.lines.id"],1);
    assert.equal(command.projection["value.slot"],undefined);
  }
});

test("both reservation keys and both campaign keys independently exclude trials, never price",async()=>{
  docs=[...trials(),sale(1)[0],sale(2)[0],sale(3,{discount:999,campaign:1})[0],
    sale(4,{discount:999,campaign:2})[0],...sale(5,{price:1,qty:1})];
  const before=Date.now();
  const data=await readRetailOrders();
  assert.ok(data.asOf>=before&&data.asOf<=Date.now());
  assert.deepEqual(data,{version:1,asOf:data.asOf,orders:[{id:orderId(5),paidFen:1,confirmedAt:at,discountFen:0,
    refundedFen:0,refundAt:null,pickupAt:null,status:"待自提",
    lines:[{id:sku(5),code:"0012",name:"合成猫粮",spec:"1kg",unit:"袋",qty:1,price:1}]}]});
});

test("same code, distinct SKU snapshots; real trial shapes are not counted on refund",async()=>{
  const rows=sale(6);
  const [line]=rows[0].value.bill.lines;
  line.qty=1;
  rows[0].value.bill.lines.push({...line,code:"0012",spec:"500g",id:sku(7)});
  docs=[...trials(),...sale(1,{discount:999,campaign:1,refund:"refunded"}),
    ...sale(2,{discount:999,campaign:2,pickup:true,refund:"refunded"}),...rows];
  const {orders}=await readRetailOrders();
  assert.equal(orders.length,1);
  assert.deepEqual(orders[0].lines.map(l=>[l.id,l.code,l.spec]),[[sku(6),"0012","1kg"],[sku(7),"0012","500g"]]);
});

test("payment and later full refund boundaries; pickup and processing are not refund events",async()=>{
  const settled=sale(10,{discount:200,pickup:true,refund:"refunded"});
  settled[2].value.expired=settled[2].value.returned.splice(0);
  docs=[...trials(),...settled,...sale(11,{refund:"processing"}),...sale(12,{pickup:true}),
    ...sale(13,{confirmedAt:at+3}),sale(14,{confirmedAt:at-1})[0]];
  calls=[];
  const {orders}=await readRetailOrders({since:at+3});
  assert.deepEqual(orders.map(o=>o.status).sort(),["已退款","待自提"].sort());
  const back=orders.find(o=>o.refundAt);
  assert.deepEqual([back.confirmedAt,back.pickupAt,back.refundAt,back.discountFen,back.refundedFen,back.paidFen],
    [at,at+1,at+3,200,800,800]);
  assert.equal(calls.length,3);
  assert.equal(calls[2].command.filter._id.$in.length,3);
  assert.ok(!JSON.stringify(calls).includes(buyer));
  docs.pop();
  const full=await readRetailOrders();
  assert.equal(full.orders.length,4);
  assert.equal(full.orders.find(o=>o.id===orderId(12)).status,"已提货");
  const pending=full.orders.find(o=>o.status==="退款中");
  assert.deepEqual([pending.refundAt,pending.refundedFen],[null,0]);
  for(const field of [buyer,owner,"ignored","tx-","openid","slot","mchid","refund_id"])
    assert.ok(!JSON.stringify(full).includes(field));
});

test("keyset pagination and batched receipt lookup preserve all SKU mappings",async()=>{
  docs=[...trials(),...Array.from({length:103},(_,n)=>sale(n+20,{refund:"refunded"})).flat()];
  calls=[];
  const {orders}=await readRetailOrders();
  assert.equal(new Set(orders.map(o=>o.id)).size,103);
  assert.equal(new Set(orders.map(o=>o.lines[0].id)).size,103);
  assert.equal(calls.filter(c=>c.command.filter.kind==="order").length,3);
  assert.ok(calls.every(c=>c.type==="QUERY"&&c.command.limit<=50));
  assert.equal(calls.length,3+1+5);
});

test("incomplete, inconsistent or unsafe evidence stops the entire feed",async()=>{
  for(const mutate of [
    (d)=>d.pop(),(d)=>d.splice(1,1),(d)=>d.splice(3,1),
    (d,o)=>o.review=true,(d,o)=>o.openid="f".repeat(64),(d,o)=>o.confirmation.payer=owner,
    (d,o)=>o.confirmation.amount++,(d,o)=>o.pickup.at=at-1,(d,o)=>o.refund.requestedAt=at+4,
    (d,o)=>o.refund.transaction_id="other",(d,o)=>o.refund.amount--,(d,o)=>o.bill.lines[0].price++,
    (d,o)=>o.bill.lines[0].id="wrong",(d,o)=>o.bill.lines[0].code=null,(d,o)=>o.bill.lines[0].qty="2",
    (d,o)=>o.bill.lines[0].spec={private:true},(d,o)=>o.bill.discounts[0].saved++,
    (d,o)=>o.bill.due={$numberLong:"9999999999999999"},(d,o)=>o.bill.lines[0].qty={$numberDouble:"2",extra:0},
    (d,o,t)=>t.owner=owner,(d,o,t)=>t.orderId=orderId(42),(d,o,t,r)=>r.owner=owner,
    (d,o,t,r)=>r.ref=orderId(22),(d,o,t,r)=>r.confirmedAt++,(d,o,t,r)=>r.returned=[],
    d=>d[0].scope=ledger,d=>d[1].key="other",d=>d[2].scope=scope
  ]){
    const rows=sale(8,{discount:100,pickup:true,refund:"refunded"});
    docs=[...rows,...trials()];
    mutate(docs,...rows.map(d=>d.value));
    docs.push(...sale(9));
    await assert.rejects(readRetailOrders(),stopped,mutate.toString());
  }
  fail=true;
  try{await assert.rejects(readRetailOrders(),stopped);}finally{fail=false;}
  calls=[];
  for(const since of [-1,NaN,"1",null,2.5])await assert.rejects(readRetailOrders({since}),stopped);
  assert.equal(calls.length,0);
});

test("CLI accepts only --ledger, a single JSON result or sanitized nonzero failure",()=>{
  // In addition to mocked imports, deny child processes and all policy file reads.
  function cli(args,broken=false){
    const preload='import {registerHooks} from "node:module";('+intercept.toString()+')(registerHooks,'+
      JSON.stringify(url.href)+');globalThis.fakeRetail={readFile:async()=>'+JSON.stringify(JSON.stringify(cfg))+
      ',storeCloud:async()=>({table:'+JSON.stringify(collection)+',pair:'+JSON.stringify(pair)+
      ',db:async()=>{'+(broken?'throw Error("ignored")':'return []')+'}})};';
    return spawnSync(process.execPath,["--permission","--allow-fs-read=storefront/v2",
      "--import","data:text/javascript,"+encodeURIComponent(preload),fileURLToPath(url),...args],{encoding:"utf8"});
  }
  const result=cli(["--ledger"]);
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stderr,"");
  assert.match(result.stdout,/^\{"version":1,"asOf":\d+,"orders":\[\]\}\n$/);
  for(const [args,broken] of [[[],false],[["--ledger","extra"],false],[["--ledger"],true]]){
    const result=cli(args,broken);
    assert.equal(result.status,1);
    assert.equal(result.stdout,"");
    assert.equal(result.stderr,stopped.message+"\n");
  }
});
