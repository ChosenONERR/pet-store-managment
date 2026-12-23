// Local protocol exercise only. Raw WeChat messages are not CloudBase's
// decrypted gateway payloads. Never infer the source from fields in a body.
import {createDecipheriv,randomBytes,sign,verify} from "node:crypto";

function requireValid(value) {
  if (!value) throw Error("支付报文校验失败");
}
function decode(value) {
  requireValid(typeof value==="string" && value.length);
  const bytes=Buffer.from(value,"base64");
  requireValid(bytes.toString("base64")===value);
  return bytes;
}

export function verifiedBody({headers,raw},platform,now) {
  requireValid(Buffer.isBuffer(raw) && raw.length<=256*1024);
  const fields=new Map();
  for (const [key,value] of Object.entries(headers)) {
    const field=key.toLowerCase();
    if (!field.startsWith("wechatpay-")) continue;
    requireValid(!fields.has(field) && typeof value==="string" && !/[\r\n]/.test(value));
    fields.set(field,value);
  }
  const stamp=fields.get("wechatpay-timestamp"), nonce=fields.get("wechatpay-nonce");
  requireValid(platform.serial && fields.get("wechatpay-serial")===platform.serial);
  requireValid(!fields.has("wechatpay-signature-type") ||
    fields.get("wechatpay-signature-type")==="WECHATPAY2-SHA256-RSA2048");
  requireValid(/^\d{10}$/.test(stamp) && Math.abs(Math.floor(now/1000)-Number(stamp))<=300);
  requireValid(nonce && nonce.length<=64 && platform.publicKey?.asymmetricKeyType==="rsa");
  const message=Buffer.concat([Buffer.from(stamp+"\n"+nonce+"\n"),raw,Buffer.from("\n")]);
  requireValid(verify("RSA-SHA256",message,platform.publicKey,decode(fields.get("wechatpay-signature"))));
  return raw.length ? JSON.parse(raw.toString("utf8")) : null;
}

function decryptNotice(envelope,platform,type) {
  requireValid(envelope.resource_type==="encrypt-resource");
  const r=envelope.resource;
  requireValid(r?.algorithm==="AEAD_AES_256_GCM" && r.original_type===type);
  requireValid(typeof r.nonce==="string" && Buffer.byteLength(r.nonce)===12 &&
    typeof (r.associated_data??"")==="string" && platform.apiV3Key?.length===32);
  const encrypted=decode(r.ciphertext);
  requireValid(encrypted.length>16);
  const decipher=createDecipheriv("aes-256-gcm",platform.apiV3Key,Buffer.from(r.nonce),{authTagLength:16});
  decipher.setAAD(Buffer.from(r.associated_data??""));
  decipher.setAuthTag(encrypted.subarray(-16));
  const plain=Buffer.concat([decipher.update(encrypted.subarray(0,-16)),decipher.final()]);
  return JSON.parse(plain.toString("utf8"));
}

export function verifiedNotice(packet,platform,now) {
  const envelope=verifiedBody(packet,platform,now);
  requireValid(envelope?.event_type==="TRANSACTION.SUCCESS");
  return decryptNotice(envelope,platform,"transaction");
}

export function verifiedRefundNotice(packet,platform,now) {
  const envelope=verifiedBody(packet,platform,now);
  requireValid(["REFUND.SUCCESS","REFUND.CLOSED","REFUND.ABNORMAL"].includes(envelope?.event_type));
  const data=decryptNotice(envelope,platform,"refund");
  requireValid(envelope.event_type==="REFUND."+data.refund_status);
  return data;
}

// The 15-minute local order expires before the 2-hour prepay session.
export function launchParams(appid,prepayId,privateKey,now) {
  requireValid(typeof prepayId==="string" && /^[a-zA-Z0-9_-]{1,64}$/.test(prepayId));
  const timeStamp=String(Math.floor(now/1000)), nonceStr=randomBytes(16).toString("hex");
  const pkg="prepay_id="+prepayId;
  const message=[appid,timeStamp,nonceStr,pkg,""].join("\n");
  const paySign=sign("RSA-SHA256",Buffer.from(message),privateKey).toString("base64");
  return {timeStamp,nonceStr,package:pkg,signType:"RSA",paySign};
}
