// Consent-only registration. This handler cannot grant access or read business data.
const {caller}=require("./shelf_caller.cjs");
const {createHash}=require("node:crypto");
const sha=value=>createHash("sha256").update(value).digest("hex");
exports.label=(batch,user)=>sha(batch+":"+user).slice(0,10);
exports.register=async(cfg,cloud,event,context,now=Date.now())=>{
  const denied={denied:true};
  if(event?.action!=="register" || event.batch!==cfg.batch ||
     !/^[a-f0-9]{32}$/.test(cfg.batch) || !Number.isSafeInteger(cfg.start) ||
     now<cfg.start || now>=cfg.start+7200000) return denied;
  // Use only the verified SDK/context identity; no event-supplied role or ID.
  const user=caller({...cfg,access:"customers"},cloud,context);
  if(!user)return denied;
  if(user===cfg.owner)return {owner:true};
  const label=exports.label(cfg.batch,user);
  const cloudPath="shelfGuests/v1/"+cfg.batch+"/"+label+".json";
  const fileContent=Buffer.from(JSON.stringify({user,at:now}));
  const stored=await cloud.uploadFile({cloudPath,fileContent});
  if(stored?.fileID!==cfg.bucket+"/"+cloudPath)throw Error("登记未确认");
  return {registered:true,label};
};
exports.main=async(event,context)=>{
  try{
    const cloud=require("wx-server-sdk");
    cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
    return await exports.register(require("./guest.json"),cloud,event,context);
  }catch{return {unavailable:true};}
};
