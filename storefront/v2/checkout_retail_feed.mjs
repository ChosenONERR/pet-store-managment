// Private host only. Importing the feed does not open a session or start polling.
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {isDeepStrictEqual} from "node:util";
import {planDashboard} from "./checkout_p5_dashboard.mjs";

const collection="checkout_p5_cart_store01";
const hash=parts=>createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0,32);
const validId=s=>typeof s==="string"&&/^[a-f0-9]{32}$/.test(s);
const positive=n=>Number.isSafeInteger(n)&&n>0;
const failure="零售订单读取或凭证核对失败";
function check(ok){
  if(!ok)throw Error(failure);
}

// checkout_p5_retail_open.mjs: use the order package, never the merchant package.
async function connect(){
  check(resolve(".").toLowerCase()===resolve(fileURLToPath(new URL("../../",import.meta.url))).toLowerCase());
  const cfg=JSON.parse(await readFile("outputs/checkout_store_retail01/open01/order/policy.json","utf8"));
  const {policy:p}=cfg;
  check(cfg.live===true&&p.edition==="retail01"&&p.collection===collection&&
    p.access==="customers"&&p.audience==="customers"&&!p.centSku&&!p.ticketCampaign&&
    p.returnValidCoupons===true&&p.maxDue===999999999&&typeof p.mchid==="string"&&/^\d{10}$/.test(p.mchid));
  const {storeCloud}=await import("./checkout_p5_store_db.mjs");
  const {db,pair,table}=await storeCloud();
  const {appid,env,owner}=pair;
  check(table===collection&&p.appid===appid&&p.env===env&&p.shopOwner===owner&&
    isDeepStrictEqual(cfg.pair,pair)&&/^[-a-z0-9]{4,64}$/.test(env)&&
    /^wx[a-f0-9]{16}$/.test(appid)&&/^[a-f0-9]{64}$/.test(owner));
  const query=async command=>{
    const rows=await db({find:collection,...command},"QUERY");
    check(Array.isArray(rows)&&rows.length<=command.limit);
    return rows;
  };
  return {query,appid,env,owner,mchid:p.mchid};
}

// Same numeric wrappers as checkout_p5_store_pickup.mjs. Never coerce a plain
// string (including SKU codes with leading zeroes) to a number.
function number(value){
  if(Number.isSafeInteger(value))return value;
  const keys=Object.keys(value??{});
  check(keys.length===1&&["$numberLong","$numberInt","$numberDouble"].includes(keys[0]));
  const raw=value[keys[0]];
  check(typeof raw==="string"&&/^-?\d+(?:\.\d+)?(?:[Ee][+-]?\d+)?$/.test(raw)&&Number.isSafeInteger(Number(raw)));
  return Number(raw);
}

const projection=fields=>({_id:1,scope:1,kind:1,key:1,
  ...Object.fromEntries(fields.split(" ").map(k=>["value."+k,1]))});
const orderFields=projection("appid mchid openid out_trade_no status currency due review transaction_id "+
  "confirmation.transaction confirmation.orderId confirmation.payer confirmation.amount confirmation.currency confirmation.confirmedAt "+
  "pickup.at pickup.by refund.status refund.by refund.orderId refund.transaction_id refund.out_refund_no refund.amount "+
  "refund.afterPickup refund.requestedAt refund.refund_id refund.confirmedAt bill.due bill.subtotal "+
  "bill.discounts.id bill.discounts.saved bill.lines.id bill.lines.code bill.lines.name bill.lines.spec bill.lines.unit bill.lines.qty bill.lines.price");
const proofFields=projection("orderId appid amount owner ref confirmedAt returned expired");
const pageSize=50;

async function scanOrders({query,appid,mchid},since){
  const filter={kind:"order","value.appid":appid,"value.mchid":mchid,"value.status":"paid"};
  if(since)filter.$or=[{"value.confirmation.confirmedAt":{$gte:since}},{"value.refund.confirmedAt":{$gte:since}}];
  const orders=[];
  let last="";
  for(;;){
    const page=await query({filter:last?{...filter,_id:{$gt:last}}:filter,projection:orderFields,sort:{_id:1},limit:pageSize});
    for(const doc of page){
      check(validId(doc._id)&&doc._id>last&&doc.kind==="order"&&doc.value.status==="paid");
      last=doc._id;
      orders.push(doc);
    }
    if(page.length<pageSize)return orders;
  }
}

// checkout_p5_cart_order.mjs: buyer-scoped orders, merchant-scoped reservations
// and receipts. Only opaque document addresses go into the CLI query arguments.
async function lookup(query,scope,keys,fields){
  const ids=keys.map(([kind,key])=>hash([kind,scope,key]));
  const found=[];
  for(let offset=0;offset<ids.length;offset+=pageSize){
    const batch=new Set(ids.slice(offset,offset+pageSize));
    const rows=await query({filter:{_id:{$in:[...batch]}},projection:fields,limit:batch.size});
    for(const doc of rows){
      check(doc.scope===scope&&batch.delete(doc._id)&&doc._id===hash([doc.kind,scope,doc.key]));
      found.push(doc);
    }
    check(!batch.size);
  }
  return found;
}

const text=s=>typeof s==="string"&&s.length<=512&&!/[\x00-\x1f]|https?:\/\/|[a-z]:[\\/]/i.test(s);
function decodeBill(bill){
  bill.subtotal=number(bill.subtotal);
  bill.due=number(bill.due);
  const seen=new Set();
  check(Array.isArray(bill.lines)&&bill.lines.length>0&&bill.lines.length<=100);
  let total=0;
  bill.lines=bill.lines.map(({id,code,name,spec,unit,qty,price})=>{
    check(typeof id==="string"&&/^p-\d{39}$/.test(id)&&!seen.has(id)&&
      typeof code==="string"&&/^(?:KW)?\d{1,18}$/i.test(code)&&
      text(name)&&name.trim()&&text(spec)&&text(unit)&&unit.trim());
    seen.add(id);
    qty=number(qty);
    price=number(price);
    check(positive(qty)&&qty<=9999&&positive(price));
    total+=qty*price;
    return {id,code:code.replace(/^KW/i,""),name,spec,unit,qty,price};
  });
  check(total===bill.subtotal&&total<=999999999);
  const tickets=new Set();
  for(const line of bill.discounts){
    const saved=number(line.saved);
    check(positive(saved)&&!tickets.has(line.id));
    tickets.add(line.id);
    total-=saved;
  }
  check(total===bill.due);
}

async function verifiedOrders(host,docs,since){
  if(!docs.length)return [];
  const {query,appid,mchid,env,owner}=host,scope=hash([mchid,env]);
  // open01 follows both closed trials. Neither a one-fen price nor a buyer
  // identity distinguishes retail; the two reservations must still exist.
  const trials=await lookup(query,scope,[["trial",appid],["trial",appid+":pickup02"]],projection("orderId"));
  const reserved=new Set(trials.map(d=>d.value.orderId));
  check(reserved.size===2&&[...reserved].every(validId));
  const campaigns=new Set([1,2].map(n=>"campaign-"+hash([appid,n])));
  const orders=new Map(),keys=[],refunds=new Map();
  for(const doc of docs){
    const {key,value:o}=doc,b=o.bill;
    check(validId(key)&&o.out_trade_no===key&&o.appid===appid&&o.mchid===mchid&&
      typeof o.openid==="string"&&/^[a-f0-9]{64}$/.test(o.openid)&&
      doc.scope===hash([appid,mchid,env,o.openid])&&doc._id===hash(["order",doc.scope,key]));
    if(reserved.has(key))continue;
    check(Array.isArray(b.discounts)&&b.discounts.every(d=>typeof d.id==="string"&&d.id.trim()));
    if(b.discounts.some(d=>campaigns.has(d.id)))continue;
    check(!orders.has(key)&&typeof o.transaction_id==="string"&&o.transaction_id.trim());
    decodeBill(b);
    o.due=number(o.due);
    const c=o.confirmation,r=o.refund;
    c.confirmedAt=number(c.confirmedAt);
    c.amount=number(c.amount);
    if(o.pickup!==undefined){
      o.pickup.at=number(o.pickup.at);
      check(o.pickup.by===owner&&o.pickup.at>=c.confirmedAt);
    }
    if(r!==undefined){
      r.requestedAt=number(r.requestedAt);
      r.amount=number(r.amount);
      check(r.by===owner&&validId(r.out_refund_no));
      if(r.status==="refunded"){
        r.confirmedAt=number(r.confirmedAt);
        check(r.confirmedAt>=r.requestedAt&&typeof r.refund_id==="string"&&r.refund_id.trim()&&!refunds.has(r.refund_id));
        refunds.set(r.refund_id,b.discounts.map(d=>d.id).sort());
        keys.push(["refund",r.refund_id]);
      }else check(r.status==="processing"&&r.confirmedAt===undefined);
    }
    check(c.confirmedAt>=since||r?.confirmedAt>=since);
    keys.push(["transaction",o.transaction_id]);
    orders.set(key,doc);
  }
  const proofs=await lookup(query,scope,keys,proofFields);
  for(const {kind,key,value:v} of proofs){
    v.amount=number(v.amount);
    if(kind==="refund"){
      v.confirmedAt=number(v.confirmedAt);
      check(Array.isArray(v.returned)&&Array.isArray(v.expired)&&
        isDeepStrictEqual([...v.returned,...v.expired].sort(),refunds.get(key)));
    }
  }
  const changes=planDashboard({collection,appid,mchid,documents:[...orders.values(),...proofs],existing:[]});
  check(changes.length===orders.size);
  return changes.map(({row})=>{
    const o=orders.get(row.id).value;
    return {id:row.id,confirmedAt:row.confirmedAt,paidFen:row.paidFen,discountFen:row.discountFen,
      refundedFen:row.refundedFen,refundAt:row.refundAt,pickupAt:o.pickup?.at??null,status:row.status,lines:o.bill.lines};
  });
}

// Reuse the initialized CLI handle in a long-lived watcher, never cache orders.
// Take the watermark before scanning so payments during pagination are replayable.
let session;
export async function readRetailOrders({since=0}={}){
  try{
    check(Number.isSafeInteger(since)&&since>=0);
    const asOf=Date.now();
    const host=await (session??=connect().catch(()=>{session=undefined;throw Error(failure);}));
    const docs=await scanOrders(host,since);
    return {version:1,asOf,orders:await verifiedOrders(host,docs,since)};
  }catch{
    throw Error(failure);
  }
}

if(import.meta.main){
  try{
    check(process.argv.length===3&&process.argv[2]==="--ledger");
    const result=await readRetailOrders();
    process.stdout.write(JSON.stringify(result)+"\n");
  }catch{
    process.stderr.write(failure+"\n");
    process.exitCode=1;
  }
}
