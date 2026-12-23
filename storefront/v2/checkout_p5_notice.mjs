// The public route has no merchant configuration. Never pass through a path,
// client action, cookies or authorization headers to the private function.
import {createServer} from "node:http";
const fail={status:500,body:{code:"FAIL",message:"通知未确认"}};
const invalid={status:400,body:{code:"FAIL",message:"仅接受微信支付通知"}};
export const path="/p5/wechat/notify";
export async function relay(req,call){
  if(req.method!=="POST"||req.url!==path||!/^application\/json(?:;|$)/i.test(req.headers["content-type"]??""))
    return invalid;
  const headers={};
  for(const field of ["signature","serial","nonce","timestamp","signature-type"]){
    const key="wechatpay-"+field,value=req.headers[key];
    if(value===undefined&&field==="signature-type")continue;
    if(typeof value!=="string"||!value||value.length>512||/[,\r\n]/.test(value))return invalid;
    headers[key]=value;
  }
  try{
    const chunks=[];
    let size=0;
    for await(const chunk of req){
      if((size+=chunk.length)>256*1024)return invalid;
      chunks.push(chunk);
    }
    const raw=Buffer.concat(chunks);
    let event;
    try{event=JSON.parse(raw.toString("utf8"));}catch{return invalid;}
    if(!["TRANSACTION.SUCCESS","REFUND.SUCCESS","REFUND.CLOSED","REFUND.ABNORMAL"].includes(event?.event_type)||
      event.resource_type!=="encrypt-resource"||event.resource?.algorithm!=="AEAD_AES_256_GCM"||
      typeof event.resource.ciphertext!=="string"||!event.resource.ciphertext||"_action" in event)return invalid;
    const packet=await call({_action:"p5_notice",headers,body:raw.toString("base64")});
    if(packet?.code||!packet?.requestId||(packet.statusCode!=null&&packet.statusCode!==200))return fail;
    const result=typeof packet.result==="string"?JSON.parse(packet.result):packet.result;
    if(result?.code==="SUCCESS")return {status:204};
    return fail;
  }catch{return fail;}
}

export function listen(call){
  createServer(async(req,res)=>{
    const result=await relay(req,call);
    res.writeHead(result.status,{"Content-Type":"application/json","Cache-Control":"no-store"});
    res.end(JSON.stringify(result.body));
  }).listen(9000,"0.0.0.0");
}
