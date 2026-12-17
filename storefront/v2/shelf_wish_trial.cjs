// Owner-only inbox. Status reads only an opaque delivery receipt, never a wish.
const { createHash } = require("node:crypto");
const { normalizeWish } = require("../miniprogram/need_guard.js");
const hash = s => createHash("sha256").update(s).digest("hex");

exports.accept = async (cfg, cloud, event, context, now) => {
  const denied = { denied:true };
  const raw = context?.environment;
  const caller = typeof raw === "string" ? JSON.parse(raw) : raw;
  const {APPID,OPENID,ENV,FROM_APPID} = cloud.getWXContext();
  if (!OPENID || caller?.WX_OPENID !== OPENID || caller.WX_APPID !== APPID ||
      APPID !== cfg.appid || (ENV && ENV !== cfg.env) || (FROM_APPID && FROM_APPID !== APPID) ||
      cfg.member !== hash([APPID,cfg.env,OPENID].join(":")) ||
      !(now >= cfg.start && now < cfg.end) || event?.batch !== cfg.batch ||
      typeof event.id !== "string" || !/^wish-[a-f0-9]{32}$/.test(event.id)) return denied;
  if (event.action === "status") {
    const key = event.receipt;
    if (typeof key !== "string" || !/^wish-[a-f0-9]{32}$/.test(key)) return denied;
    const fileID = cfg.bucket+"/shelfWishReceipts/"+cfg.batch+"/"+key+".json";
    let receipt;
    try {
      const {fileContent}=await cloud.downloadFile({fileID});
      receipt=JSON.parse(fileContent.toString());
    } catch { return {id:event.id,queued:true}; }
    if (receipt?.batch !== cfg.batch || receipt.id !== key) return denied;
    if (receipt.status === "failed") return {id:event.id,failed:true};
    if (receipt.status !== "confirmed") return denied;
    return {id:event.id,queued:false,saved:true,notified:true};
  }
  if (event.action !== undefined) return denied;
  const text = normalizeWish(event.text);
  if (!text || /[\x00-\x08\x0b-\x1f]/.test(text)) return denied;
  // New client id after re-opening the phone must not duplicate a delivery.
  const id = "wish-" + hash(cfg.batch+":"+text).slice(0,32);
  const cloudPath = "shelfWishTrial/"+cfg.batch+"/"+id+".json";
  const fileContent = Buffer.from(JSON.stringify({id,text,at:now}));
  const result = await cloud.uploadFile({cloudPath,fileContent});
  if (result?.fileID !== cfg.bucket+"/"+cloudPath) throw Error("write unverified");
  return {id:event.id,receipt:id,queued:true,saved:false,notified:false};
};

exports.main = async (event,context) => {
  try {
    const cloud = require("wx-server-sdk");
    cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
    return await exports.accept(require("./private.json"),cloud,event,context,Date.now());
  } catch { return { unavailable:true }; }
};
