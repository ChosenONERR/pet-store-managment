exports.main=async(event,context)=>{
  const denied={denied:true};
  for(const key of ["WritableStream","ReadableStream","TransformStream"])
    if(!globalThis[key])globalThis[key]=require("node:stream/web")[key];
  const cloud=require("wx-server-sdk");
  cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
  const cfg=require("./policy.json");
  const duration=cfg.duration===86400000?86400000:7200000;
  if(!Number.isSafeInteger(cfg.start)||Date.now()<cfg.start||Date.now()>=cfg.start+duration||
    require("./shelf_caller.cjs").caller({...cfg,access:"members",members:[cfg.owner]},cloud,context)!==cfg.owner)return denied;
  if(event?.action==="list")return {items:cfg.rows.map(r=>r.product)};
  if(event?.action!=="scan")return denied;
  const row=cfg.rows.find(r=>r.scene===event.scene);
  return row?{state:"ok",product:row.product}:{state:"invalid"};
};
