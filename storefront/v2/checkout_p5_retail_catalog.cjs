// Same verified file as scan resolution and merchant re-pricing.
let current,previous,handler;
exports.main=async(event,context)=>{
  try{
    const cloud=require("wx-server-sdk"),cfg=require("./customer.json");
    if(!current){
      cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
      current=(await import("./checkout_p5_retail.mjs")).snapshots(cloud,cfg);
    }
    const wx=cloud.getWXContext();
    const check=event?.check==="retail_locked"&&!wx?.OPENID&&!wx?.APPID&&!event.userInfo&&
      (process.env.TCB_ENV||process.env.SCF_NAMESPACE)===cfg.env;
    if(!check&&!require("./shelf_caller.cjs").caller(cfg,cloud,context))return {denied:true};
    const batch=await current();
    if(previous!==batch){
      const {reader}=await import("./shelf_reader.mjs");
      const {revision,images,root,updatedAt,raw}=batch;
      handler=require("./catalogue.cjs").catalogue({...cfg,revision,images,root,updatedAt},cloud,reader,async()=>Buffer.from(raw));
      previous=batch;
    }
    if(check)return {revision:batch.revision,count:batch.allowed.length};
    return handler(event,context);
  }catch{return {unavailable:true};}
};
