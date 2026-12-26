// Cloud SDK 3.0.1 returns errCode and keeps snake_case fields when convertCase is false.
exports.status=async function(cloud,appid){
  try{
    const r=await cloud.openapi({appid,convertCase:false}).wxa.sec.order.isTradeManaged({appid});
    const code=r?.errCode??r?.errcode;
    if(code===0&&typeof r.is_trade_managed==="boolean")return {managed:r.is_trade_managed,code};
    return {code:Number.isInteger(code)?code:null};
  }catch(e){
    const message=String(e?.errMsg??e?.message??"");
    const hint=message.match(/INVALID_ACCESS_TOKEN|permission denied|no permission|not supported|api unauthorized|function not found|invalid appid|access denied|missing appid|invalid api|unknown api|not exist|timeout|system error|unavailable|unsupported|未授权|未开通|无权限/ig)??[];
    const detail=message.match(/\b(?:48001|40013|40097|61003|604101|604100|604102|601001|40001|42001|41001)\b/g)??[];
    const tags=["system","openapi","tcb","cloud","permission","token","resource","auth","appid","app","api","invalid","unknown","call","function","request","error","fail","env","not","found","support","user","wx","expired","denied","access","environment","context","login","source","sdk","internal","timeout","unavailable","data","illegal","params","service","unsupported","only","missing","empty","response","parameter","exist","account","id","origin","invoke","limit","exceed","method","binding","current","platform","miniprogram","client"];
    const words=message.toLowerCase().split(/[^a-z]+/).filter(w=>tags.includes(w)).slice(0,25);
    return {code:Number.isInteger(e?.errCode)?e.errCode:null,hint,detail,words};
  }
};
let ready=false;
exports.main=async (event,context)=>{
  const cloud=require("wx-server-sdk"),cfg=require("./binding.json");
  if(!ready){cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});ready=true;}
  const wx=cloud.getWXContext();
  if((process.env.TCB_ENV||process.env.SCF_NAMESPACE)!==cfg.env||
     wx?.ENV&&wx.ENV!==cfg.env||
     event?.check!=="shipping_status")return {denied:true};
  if(wx?.OPENID||wx?.APPID||event?.userInfo){
    const {caller}=require("./shelf_caller.cjs");
    if(wx.ENV!==cfg.env||!caller(cfg,cloud,context))return {denied:true};
  }
  return exports.status(cloud,cfg.appid);
};
