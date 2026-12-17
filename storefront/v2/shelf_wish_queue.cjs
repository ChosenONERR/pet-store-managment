// The phone can submit or check its own opaque receipt. No list, read-body or ACK action.
const {createHash} = require("node:crypto");
const {normalizeWish} = require("../miniprogram/need_guard.js");
const {caller} = require("./shelf_caller.cjs");
const hash = value => createHash("sha256").update(value).digest("hex");
const prefix = "shelfWishes/v1/";
const keyFor = (nonce,digest) => "wish-"+hash(nonce+":"+digest).slice(0,32);
exports.keyFor = keyFor;
exports.prefix = prefix;

exports.accept = async (cfg,cloud,event,context,now=Date.now()) => {
  const user = caller(cfg,cloud,context);
  const denied = {denied:true};
  if (!user || typeof event?.id !== "string" || !/^wish-[a-f0-9]{32}$/.test(event.id)) return denied;
  const {id,action} = event;
  const nonce = hash(user+":"+id);
  if (action === "status") {
    if (typeof event.receipt !== "string" || !/^[a-f0-9]{64}$/.test(event.receipt)) return denied;
    const key = keyFor(nonce,event.receipt);
    const fileID = cfg.bucket+"/"+prefix+"confirmed/"+key+".json";
    try {
      const {fileContent} = await cloud.downloadFile({fileID});
      const ack = JSON.parse(fileContent.toString());
      if (ack.id !== key || ack.status !== "confirmed") return denied;
      return {id,queued:false,saved:true,notified:true};
    } catch { return {id,queued:true,saved:false,notified:false}; }
  }
  if (action !== "submit") return denied;
  const text = normalizeWish(event.text);
  if (!text || /[\x00-\x08\x0b-\x1f]/.test(text)) return denied;
  const receipt = hash(text);
  const key = keyFor(nonce,receipt);
  const cloudPath = prefix+"incoming/"+key+".json";
  const fileContent = Buffer.from(JSON.stringify({id:key,nonce,text,at:now}));
  const stored = await cloud.uploadFile({cloudPath,fileContent});
  if (stored?.fileID !== cfg.bucket+"/"+cloudPath) throw Error("未确认保存");
  return {id,receipt,queued:true,saved:false,notified:false};
};

exports.main = async (event,context) => {
  try {
    const cloud = require("wx-server-sdk");
    cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
    return await exports.accept(require("./customer.json"),cloud,event,context);
  } catch { return {unavailable:true}; }
};
