// Installed only on the existing client-denied merchant and timer functions.
// No window is created by this code. Absence of the administrator record keeps
// payment, pickup, refunds and all new ticket operations closed.
const triggerName="StoreCheck02";
const earliest=Date.parse("2026-12-24T01:00:00+08:00");
function validWindow(data,policy){
  return data?.kind==="window"&&data.revision===policy.revision&&data.maxDue===1&&
    data.pickupAllowed===true&&Number.isSafeInteger(data.start)&&
    data.start>=earliest&&data.start<earliest+3600000&&data.start<=Date.now();
}
const target="petstar-pay-2zyv7xbn-demo-scfweb";
const denied={denied:true};
function privateCloud(cloud,policy){
  const wx=cloud.getWXContext();
  return (process.env.TCB_ENV||process.env.SCF_NAMESPACE)===policy.env&&
    (!wx?.ENV||wx.ENV===policy.env)&&!wx?.OPENID&&policy.collection==="checkout_p5_cart_store01";
}
exports.timer=async(cloud,policy,event)=>{
  if(!privateCloud(cloud,policy)||event?.Type!=="Timer"||event.TriggerName!==triggerName)return denied;
  if(event.checkOnly!==true){
    const {data}=await cloud.database({throwOnNotFound:false}).collection(policy.collection).doc("storeWindow02").get();
    if(!validWindow(data,policy)||Date.now()>=data.start+7200000)return denied;
  }
  const {timerEntry}=await import("./checkout_p5_cart_access.mjs");
  const forward=async request=>{
    const sdk=require("@cloudbase/js-sdk").init({env:policy.env,endPointMode:"GATEWAY"});
    const reply=await sdk.callFunction({name:target,method:"POST",
      header:{"X-Tcb-Webfn":"true","Content-Type":"application/json"},
      data:request?{_action:"store_timer",request}:{_action:"store_status"}},undefined,{timeout:15000,retryOptions:{retries:0}});
    return {...reply,requestId:reply.requestID??reply.requestId};
  };
  if(event.checkOnly===true){
    const reply=await forward(null);
    if(!reply.requestId||reply.code||reply.statusCode!=null&&reply.statusCode!==200)return denied;
    const data=typeof reply.result==="string"?JSON.parse(reply.result):reply.result;
    if(typeof data?.locked!=="boolean")return denied;
    return {locked:data.locked,pickupAllowed:data.pickupAllowed===true};
  }
  const scoped={...policy,access:"members",members:[policy.shopOwner]};
  return timerEntry({cloud,policy:scoped,triggerName,forward})(event);
};

exports.receiver=async(cloud,cfg)=>{
  const {policy,pair,shelf,url}=cfg;
  const {path}=await import("./checkout_p5_notice.mjs");
  const e=process.env;
  if(!privateCloud(cloud,policy)||e.appId!==policy.appid||e.merchantId!==policy.mchid||
    new URL(url).pathname!==path||!url.startsWith("https://"+policy.env+"-"))throw Error("binding");
  const WxPay=require("wechatpay-node-v3"),publicKey=e.wxPayPublicKey.replaceAll("\\n","\n");
  const {appid,mchid,env}=policy;
  const merchant={appid,mchid,env,notifyUrl:url,
    platform:{publicKey:require("node:crypto").createPublicKey(publicKey),serial:e.wxPayPublicKeyId,
      apiV3Key:Buffer.from(e.apiV3Key)},
    createSdk:()=>new WxPay({appid,mchid,serial_no:e.merchantSerialNumber,key:e.apiV3Key,privateKey:e.privateKey,publicKey}),
    request:(url,opts)=>fetch(url,opts)};
  if(policy.edition==="retail01"){
    const {paymentHost}=await import("./checkout_p5_retail.mjs");
    const service=await paymentHost(cloud,cfg,merchant);
    return packet=>privateCloud(cloud,policy)?service(packet):denied;
  }
  const {storeReceiver}=await import("./checkout_p5_store_cent.mjs");
  const host={policy,pair,cloud,triggerName};
  const db=cloud.database({throwOnNotFound:false});
  return async packet=>{
    if(!privateCloud(cloud,policy)||!["store_timer","store_customer","store_status","p5_notice"].includes(packet?._action))return denied;
    const {data}=await db.collection(policy.collection).doc("storeWindow02").get();
    if(data===null)return {locked:true};
    if(!validWindow(data,policy))return denied;
    const active=()=>data.enabled===true&&Date.now()<data.start+7200000;
    if(packet._action==="store_status")return {locked:!active(),pickupAllowed:active()};
    return storeReceiver(host,{shelf,start:data.start,merchant:{...merchant,enabled:active},
      allowOrders:active,allowRefund:active,allowPickup:()=>active()&&data.pickupAllowed===true})(packet);
  };
};

exports.listen=(cloud,cfg)=>{
  let service;
  require("node:http").createServer(async(req,res)=>{
    let code=403,result=denied;
    try{
      if(req.method==="POST"){
        const chunks=[];let size=0;
        for await(const part of req){
          if((size+=part.length)>500000)throw Error();
          chunks.push(part);
        }
        const packet=JSON.parse(Buffer.concat(chunks).toString("utf8"));
        service??=exports.receiver(cloud,cfg);
        result=await (await service)(packet);
        code=packet?._action==="p5_notice"&&result.code!=="SUCCESS"?500:200;
      }
    }catch{code=500;result={unavailable:true};}
    res.writeHead(code,{"Content-Type":"application/json","Cache-Control":"no-store"});
    res.end(JSON.stringify(result));
  }).listen(9000,"0.0.0.0");
};
