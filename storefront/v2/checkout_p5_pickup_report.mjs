// The merchant HTTP function isn't triggered directly by the mini program.
// Use the official stable credential without forced refresh; never expose it to callers.
const origin="https://api.weixin.qq.com";
const upload="/wxa/sec/order/upload_shipping_info";
const checks=[
  ["/wxa/sec/order/is_trade_managed","is_trade_managed"],
  ["/wxa/sec/order/is_trade_management_confirmation_completed","completed"]
];

export function pickupReporter(policy,secret,request=fetch){
  const {appid,env,mchid}=policy;
  let cached,refreshing;
  const configured=()=>typeof secret==="string"&&!!secret.trim()&&/^wx[a-f0-9]{16}$/.test(appid);
  async function send(path,body,signal){
    try{
      const response=await request(origin+path,{method:"POST",headers:{"Content-Type":"application/json"},
        redirect:"error",body:JSON.stringify(body),signal});
      if(!response.ok)throw Error();
      return await response.json();
    }catch{throw Error("微信接口未确认");}
  }
  async function credential(){
    if(!configured())throw Error("未配置");
    if(cached?.until>Date.now())return cached;
    refreshing??=(async()=>{
      const start=Date.now();
      const r=await send("/cgi-bin/stable_token",{grant_type:"client_credential",appid,secret,force_refresh:false},
        AbortSignal.timeout(3000));
      if(typeof r?.access_token!=="string"||!r.access_token||!Number.isSafeInteger(r.expires_in)||r.expires_in<=120)
        return {code:Number.isInteger(r?.errcode)?r.errcode:null};
      return cached={value:r.access_token,until:start+(Math.min(7200,r.expires_in)-120)*1000};
    })().finally(()=>{refreshing=null;});
    return refreshing;
  }
  async function call(path,body,signal){
    const token=await credential();
    if(!token.value||signal.aborted)throw Error("调用凭证不可用");
    const r=await send(path+"?access_token="+encodeURIComponent(token.value),body,signal);
    if([40001,40014,42001].includes(r?.errcode)&&cached===token)cached=null;
    return r;
  }
  const enabled=()=>configured()&&policy.reportPickup===true;
  return {appid,env,mchid,enabled,
    async check(){
      if(!configured())return {state:"not_configured"};
      const token=await credential();
      if(!token.value)return {state:"credential",code:token.code};
      const status={};
      for(const [path,key] of checks){
        const r=await call(path,{appid},AbortSignal.timeout(3000));
        status[key]={code:Number.isInteger(r?.errcode)?r.errcode:null,
          value:r?.errcode===0&&typeof r[key]==="boolean"?r[key]:null};
      }
      return status;
    },
    async post(path,body,{signal}){
      if(!enabled()||path!==upload||body?.logistics_type!==4||body.delivery_mode!==1||
        body.order_key?.order_number_type!==2||!body.order_key.transaction_id||!body.payer?.openid||
        body.shipping_list?.length!==1||!body.shipping_list[0].item_desc||!body.upload_time)
        throw Error("自提信息不完整");
      // Never resubmit an uncertain delivery. Existing owner workflow records review.
      const result=await call(upload,body,signal);
      return {errcode:result?.errcode===0?0:null};
    }
  };
}
