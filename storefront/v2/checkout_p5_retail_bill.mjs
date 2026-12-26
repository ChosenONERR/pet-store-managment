// Private, read-only reconciliation of the two approved shopping-cart batches.
// No caller-controlled URL, query fields, order numbers, headers, or file export.
import {randomBytes,sign,createHash} from "node:crypto";
import {verifiedBody} from "./checkout_p5_wechat.mjs";
import {reconcileCartBills} from "./checkout_p5_cart_bill.mjs";

const origin="https://api.mch.weixin.qq.com";
const day=time=>new Date(time+28800000).toISOString().slice(0,10);
export async function audit({cloud,policy,merchant},date){
  if(!["2026-12-23","2026-12-24"].includes(date)||day(Date.now()-36000000)<=date)
    return {ok:false,stage:"not_due"};
  const {appid,mchid,collection}=policy;
  let stage="orders";
  try{
    const db=cloud.database({throwOnNotFound:false}),orders=[];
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
    const get=async path=>{
      const headers=merchant.billHeaders(path);
      const res=await merchant.request(origin+path,{method:"GET",headers,redirect:"error",signal:AbortSignal.timeout(6000)});
      if(res.status!==200){stage+="_"+res.status;await res.body?.cancel();throw Error();}
      const parts=[];let bytes=0;
      for await(const p of res.body){
        if((bytes+=p.length)>12*1024*1024)throw Error();
        parts.push(p);
      }
      return {headers:Object.fromEntries(res.headers),raw:Buffer.concat(parts)};
    };
    stage="request";
    const info=verifiedBody(await get("/v3/bill/tradebill?bill_date="+date+"&bill_type=ALL"),merchant.platform,Date.now());
    stage="download";
    const url=new URL(info.download_url);
    if(url.origin!==origin||url.username||url.password||url.hash||!url.search||
       !["/v3/billdownload/file","/v3/bill/downloadurl"].includes(url.pathname))throw Error();
    const {raw}=await get(url.pathname+url.search);
    stage="checksum";
    if(info.hash_type!=="SHA1"||createHash("sha1").update(raw).digest("hex")!==info.hash_value.toLowerCase())throw Error();
    stage="format";
    const text=raw.toString("utf8");
    const result=reconcileCartBills({appid,mchid,orders,bills:[{date,text}]});
    return result.ok?{...result,count:orders.length,date}:{ok:false,stage:"compare",reasons:result.issues.map(i=>i.reason)};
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
