// Existing client-denied service. No caller-supplied URL, order, or write actions.
const cloud=require("wx-server-sdk"),{env}=require("./policy.json");
cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
exports.main=async event=>{
  const wx=cloud.getWXContext(),check=event?.check;
  const daily=check==="daily_bill"&&typeof event.date==="string"&&/^\d{4}-\d\d-\d\d$/.test(event.date);
  if(wx?.OPENID||wx?.APPID||event?.userInfo||event?.Type||(!daily&&!["status","2026-12-23","2026-12-24"].includes(check))||
    (process.env.TCB_ENV||process.env.SCF_NAMESPACE)!==env)return {denied:true};
  try{
    const reply=await require("@cloudbase/js-sdk").init({env,endPointMode:"GATEWAY"}).callFunction({
      name:"petstar-pay-2zyv7xbn-demo-scfweb",method:"POST",header:{"X-Tcb-Webfn":"true","Content-Type":"application/json"},
      data:check==="status"?{_action:"store_status"}:daily?{_action:"store_daily_bill",date:event.date}:{_action:"store_bill",date:check}
    },undefined,{timeout:18000,retryOptions:{retries:0}});
    if(!(reply.requestID||reply.requestId)||reply.code||reply.statusCode!=null&&reply.statusCode!==200)return {stage:"link"};
    const r=typeof reply.result==="string"?JSON.parse(reply.result):reply.result;
    if(check==="status")return {locked:r.locked===true,retail:r.retail===true,revision:r.revision};
    const {ok,stage,count,paidFen,refundedFen,reasons}=r;
    return {ok,stage,count,paidFen,refundedFen,reasons,...(daily?{date:r.date}:{})};
  }catch{return {stage:"connection"};}
};
