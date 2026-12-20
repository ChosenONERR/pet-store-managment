exports.main=async(event,context)=>{
  const denied={denied:true};
  let step="sdk";
  try {
    // Node 16 exposes Web Streams via the built-in module, not globals.
    for(const name of ["WritableStream","ReadableStream","TransformStream"])
      if(!globalThis[name])globalThis[name]=require("node:stream/web")[name];
    const cloud=require("wx-server-sdk");
    step="policy";
    const cfg=require("./policy.json");
    step="caller";
    const {caller}=require("./shelf_caller.cjs");
    step="init";
    cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
    step="identity";
    const active=()=>Date.now()>=cfg.start && Date.now()<cfg.start+7200000;
    if(!active() || caller({...cfg,access:"members",members:[cfg.owner]},cloud,context)!==cfg.owner)return denied;
    if(event.action==="access")return {owner:true};
    if(event.action==="overview"){
      const {ownerDesk}=await import("./checkout_owner.mjs");
      return {...ownerDesk(cfg.owner)(cfg.owner,event),pairing:true};
    }
    if(!["pending","decide"].includes(event.action))return denied;
    const get=async name=>(await cloud.downloadFile({fileID:cfg.bucket+"/"+cfg.folder+name})).fileContent;
    const {requestId,code,until}=JSON.parse(await get("current.json"));
    const ms=until-Date.now();
    if(!active() || !Number.isSafeInteger(until)||ms<=0||ms>90000||!/^[a-f0-9]{48}$/.test(requestId))return {pending:null};
    const base=cfg.folder+requestId+"-";
    for(const choice of ["reject","approve"]){
      try {await get(requestId+"-"+choice);return {pending:null};}
      catch(e){if(!/not exist|not found|NoSuchKey|404|-503003|-501007/i.test(String(e)))throw e;}
    }
    if(event.action==="pending")return {pending:{requestId,code,ms}};
    if(event.requestId!==requestId||!["approve","reject"].includes(event.choice)||Date.now()>=until||!active())return denied;
    const cloudPath=base+event.choice;
    const stored=await cloud.uploadFile({cloudPath,fileContent:Buffer.from("1")});
    return {accepted:stored.fileID===cfg.bucket+"/"+cloudPath};
  }catch(e){return {unavailable:true,step,missing:e.code==="MODULE_NOT_FOUND",
    kind:step==="sdk"?e.name:undefined,
    issue:step==="sdk"?String(e.message).match(/^[a-zA-Z_.]+ is not (?:defined|a function)|Unexpected token .{1,4}|require\(\) of ES Module|Class extends value undefined/)?.[0]:undefined,
    dep:step==="sdk"?String(e.stack).match(/node_modules\/([a-z0-9-]+)\//)?.[1]:undefined};}
};
