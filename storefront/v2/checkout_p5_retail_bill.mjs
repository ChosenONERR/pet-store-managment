// Private merchant runtime, GET only. Never return source rows or download links.
import {randomBytes,sign,createHash} from "node:crypto";
import {verifiedBody} from "./checkout_p5_wechat.mjs";
import {reconcileCartBills,reconcileDay} from "./checkout_p5_cart_bill.mjs";
import {boundRefund} from "./checkout_p5_cart_refund.mjs";

const origin="https://api.mch.weixin.qq.com";
const day=time=>new Date(time+28800000).toISOString().slice(0,10);
const ms=86400000;
function check(ok){if(!ok)throw Error("unverified");}
function validTime(t){return Number.isSafeInteger(t)&&t>0;}
function validId(id){return typeof id==="string"&&/^[a-f0-9]{32}$/.test(id);}
function platformDay(value,first,last){
  check(typeof value==="string"&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:Z|[+-]\d\d:\d\d)$/.test(value));
  const d=day(Date.parse(value));
  check(d>=day(first)&&d<=day(last));
  return d;
}

// Never infer the provider's date from local confirmation alone. Only query
// the original transaction when the possible interval spans midnight.
async function expectedEvents(db,{collection,appid,mchid},date,query){
  check(collection==="checkout_p5_cart_store01"&&/^\d{10}$/.test(mchid)&&/^wx[a-f0-9]{16}$/.test(appid));
  const orders=new Set(),events=[];
  for(const table of [collection,"checkout_p5_cart_centmall01"]){
    let cursor="";
    const filter={kind:"order","value.appid":appid,"value.mchid":mchid};
    const scan=()=>db.collection(table).where(filter);
    const {total}=await scan().count();
    check(Number.isSafeInteger(total)&&total>=0);
    let read=0;
    while(read<total){
      const q=cursor?db.collection(table).where({...filter,_id:db.command.gt(cursor)}):scan();
      const {data}=await q.orderBy("_id","asc").limit(50).get();
      check(Array.isArray(data)&&data.length&&data.length<=50);
      for(const {_id,value:o} of data){
        check(validId(_id)&&_id>cursor&&validId(o.out_trade_no)&&o.appid===appid&&o.mchid===mchid&&
          !orders.has(o.out_trade_no)&&validTime(o.createdAt));
        cursor=_id;
        orders.add(o.out_trade_no);
        if(day(o.createdAt)>date)continue;
        if(o.status!=="paid"){
          check(["pending","closed"].includes(o.status)&&!o.review&&!o.needsAttention&&
            !o.confirmation&&!o.transaction_id&&!o.notifiedTransaction&&!o.refund);
          continue;
        }
        const paid=o.confirmation?.confirmedAt,r=o.refund;
        check(validTime(paid)&&paid>=o.createdAt);
        let pay=false,refund=false;
        if(date<=day(paid)){
          pay=day(o.createdAt)===day(paid);
          if(!pay){
            const p=await query("/v3/pay/transactions/out-trade-no/"+o.out_trade_no+"?mchid="+mchid);
            check(p.appid===appid&&p.mchid===mchid&&p.out_trade_no===o.out_trade_no&&
              p.transaction_id===o.transaction_id&&["SUCCESS","REFUND"].includes(p.trade_state)&&
              p.amount?.total===o.due&&p.amount.currency==="CNY");
            pay=platformDay(p.success_time,o.createdAt,paid)===date;
          }
        }
        if(r){
          check(boundRefund(o)&&validTime(r.requestedAt));
          if(day(r.requestedAt)<=date){
            check(r.status==="refunded"&&validTime(r.confirmedAt)&&r.confirmedAt>=r.requestedAt);
            if(date<=day(r.confirmedAt)){
              refund=day(r.requestedAt)===day(r.confirmedAt);
              if(!refund){
                const f=await query("/v3/refund/domestic/refunds/"+r.out_refund_no);
                check(f.out_trade_no===o.out_trade_no&&f.transaction_id===o.transaction_id&&
                  f.out_refund_no===r.out_refund_no&&f.refund_id===r.refund_id&&f.status==="SUCCESS"&&
                  f.amount?.total===o.due&&f.amount.refund===o.due&&f.amount.currency==="CNY");
                refund=platformDay(f.create_time,r.requestedAt,r.confirmedAt)===date;
              }
            }
          }
        }
        if(pay||refund)events.push({order:o,pay,refund});
      }
      read+=data.length;
    }
    check(read===total&&(await scan().count()).total===total);
  }
  return events;
}

export async function audit({cloud,policy,merchant},date,daily=false){
  const now=Date.now();
  if(typeof date!=="string"||!/^\d{4}-\d\d-\d\d$/.test(date)||!Number.isFinite(Date.parse(date))||
    day(Date.parse(date))!==date||day(now-36000000)<=date||
    (daily?(date<"2026-12-23"||date<day(now-60*ms)):!["2026-12-23","2026-12-24"].includes(date)))
    return {ok:false,stage:"not_due"};
  const {appid,mchid,collection}=policy;
  let stage="orders";
  try{
    const db=cloud.database({throwOnNotFound:false}),orders=[];
    const get=async (path,allowMissing=false)=>{
      const headers=merchant.billHeaders(path);
      const res=await merchant.request(origin+path,{method:"GET",headers,redirect:"error",signal:AbortSignal.timeout(6000)});
      if(res.status!==200&&!(allowMissing&&[400,404].includes(res.status))){
        stage+="_"+res.status;await res.body?.cancel();throw Error();
      }
      const parts=[];let bytes=0;
      for await(const p of res.body){
        if((bytes+=p.length)>12*1024*1024)throw Error();
        parts.push(p);
      }
      return {headers:Object.fromEntries(res.headers),raw:Buffer.concat(parts),status:res.status};
    };
    let events;
    if(daily){
      events=await expectedEvents(db,policy,date,async path=>{
        stage="original";
        const proof=verifiedBody(await get(path),merchant.platform,Date.now());
        stage="orders";
        return proof;
      });
    }else{
      for(const table of [collection,"checkout_p5_cart_centmall01"]){
        const {data}=await db.collection(table).where({kind:"order","value.appid":appid,"value.mchid":mchid}).limit(50).get();
        if(data.length>=50)throw Error();
        for(const {value:o} of data){
          if(day(o.createdAt)!==date)continue;
          if(day(o.confirmation.confirmedAt)!==date||day(o.refund.confirmedAt)!==date)throw Error();
          orders.push(o);
        }
      }
      if(orders.length!==(date==="2026-12-23"?2:1))throw Error();
    }
    stage="request";
    const packet=await get("/v3/bill/tradebill?bill_date="+date+"&bill_type=ALL",daily);
    const info=verifiedBody(packet,merchant.platform,Date.now());
    if(packet.status!==200){
      if(info.code==="NO_STATEMENT_EXIST"){
        if(events.length)return {ok:false,stage:"missing"};
        return {ok:true,date,count:0,paidFen:0,refundedFen:0};
      }
      return {ok:false,stage:info.code==="STATEMENT_CREATING"?"creating":"request"};
    }
    stage="download";
    const url=new URL(info.download_url);
    if(url.origin!==origin||url.username||url.password||url.hash||!url.search||
       !["/v3/billdownload/file","/v3/bill/downloadurl"].includes(url.pathname))throw Error();
    const {raw}=await get(url.pathname+url.search);
    stage="checksum";
    if(info.hash_type!=="SHA1"||createHash("sha1").update(raw).digest("hex")!==info.hash_value.toLowerCase())throw Error();
    stage="format";
    const text=new TextDecoder("utf-8",{fatal:true}).decode(raw);
    const result=daily?reconcileDay({appid,mchid,events,date,text}):
      reconcileCartBills({appid,mchid,orders,bills:[{date,text}]});
    return result.ok?{...result,count:daily?events.length:orders.length,date}:
      {ok:false,stage:"compare",reasons:[...new Set(result.issues.map(i=>i.reason))]};
  }catch{return {ok:false,stage};}
}

// Standard merchant v3 GET signing. Runs in the existing private merchant runtime only.
export function billHeaders(path){
  const {merchantId,merchantSerialNumber,privateKey}=process.env;
  const nonce=randomBytes(16).toString("hex"),ts=Math.floor(Date.now()/1000);
  const message=["GET",path,ts,nonce,"",""].join("\n");
  const signature=sign("RSA-SHA256",Buffer.from(message),privateKey).toString("base64");
  const fields={mchid:merchantId,serial_no:merchantSerialNumber,nonce_str:nonce,timestamp:ts,signature};
  return {Accept:"application/json","User-Agent":"StoreBill/1.0",
    Authorization:"WECHATPAY2-SHA256-RSA2048 "+Object.entries(fields).map(([k,v])=>k+'="'+v+'"').join(",")};
}
