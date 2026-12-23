const {createHash}=require("node:crypto");
const sha=s=>createHash("sha256").update(s).digest("hex");
const denied={denied:true};
const table="checkout_p5_cart_centmall01";
const target="petstar-pay-2zyv7xbn-demo-scfweb";
const triggerName="P5CartCheck01";

exports.run=async(p,event,context,cloud,now=Date.now,hostEnv=process.env.TCB_ENV||process.env.SCF_NAMESPACE)=>{
  const {role,env,appid,start,owner}=p;
  const until=start+7200000;
  // Leave time for the longest function invocation to finish inside the window.
  const active=()=>Number.isSafeInteger(start)&&now()>=start&&now()<until-30000;
  if(!active())return {expired:true};
  if(!event||!["order","timer","private"].includes(role)||!/^wx[a-f0-9]{16}$/.test(appid)||
    !/^[a-f0-9]{64}$/.test(owner))return denied;
  const wx=cloud.getWXContext();
  // wx-server-sdk returns {} when WX_CONTEXT_KEYS is absent on a server call.
  if(role==="order"?wx?.ENV!==env:hostEnv!==env||(wx?.ENV!==undefined&&wx.ENV!==env))return denied;
  if(role==="timer"&&wx?.OPENID)return denied;
  const {requestField,orderEntry,timerEntry,privateEntry}=await import("./checkout_p5_cart_access.mjs");
  const catalog=Buffer.from(JSON.stringify(p.catalog));
  const guest=x=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x)&&x!==owner&&sha(p.identityBatch+x)===p.guest;
  const actor=role==="order"?require("./shelf_caller.cjs").caller({appid,env,access:"customers"},cloud,context):event.owner;
  if((role==="order"||event._action==="cart_customer")&&actor!==owner&&!guest(actor))return denied;
  const policy={appid,env,mchid:p.mchid,collection:table,access:"members",members:[owner,guest(actor)?actor:p.guest],
    shopOwner:owner,returnValidCoupons:true,ticketCampaign:{id:1,terms:{type:"minus",min:9800,value:9799,
    cap:0,limit:1,per:1,stack:true,show:true,start,end:until,useStart:start,useEnd:until}},
    maxAge:7200000,maxDue:1,updatedAt:start,revision:sha(catalog)};
  let phase="handoff";
  const host={cloud,policy,now,triggerName,forward:async data=>{
    if(!active())throw Error("expired");
    phase="forward";
    let packet;
    try{packet=await require("@cloudbase/js-sdk").init({env,endPointMode:"GATEWAY"}).callFunction({
      name:target,method:"POST",header:{"X-Tcb-Webfn":"true","Content-Type":"application/json"},data
    },undefined,{timeout:15000,retryOptions:{retries:0}});}
    catch(e){
      if(role!=="timer")throw e;
      const code=Number(e?.errCode??e?.code);
      phase=Number.isSafeInteger(code)?"forward:"+code:"forward";
      throw e;
    }
    if(!active())throw Error("expired");
    phase="reply";
    return {...packet,requestId:packet.requestID??packet.requestId};
  }};
  if(role==="order"){
    // Only project business fields; identity still comes from both WX contexts.
    const {action,envName}=event;
    if(!Object.hasOwn(event,"action")||!requestField(action)||
      (envName!==undefined&&envName!==env)||
      ["_action","owner","openid","payer","appid","mchid","amount","due","price","status",
        "payment","refund","grant","cartRequest","transaction_id","out_trade_no",
        action==="preview"?"key":"lines"].some(k=>Object.hasOwn(event,k)))return denied;
    const field=requestField(action);
    if(!Object.hasOwn(event,field))return denied;
    return orderEntry(host)({action,[field]:event[field]},context);
  }
  if(role==="timer"){
    if(event.Type!=="Timer"||!p.names.includes(event.TriggerName))return denied;
    try{return await timerEntry(host)({Type:"Timer",TriggerName:triggerName});}
    catch{return {unavailable:true,phase};}
  }
  if(event.envName!==undefined&&event.envName!==env)return denied;

  const {cartBackend}=await import("./checkout_p5_cart_backend.mjs");
  const e=process.env,WxPay=require("wechatpay-node-v3");
  const publicKey=e.wxPayPublicKey.replaceAll("\\n","\n");
  if(e.appId!==appid||e.merchantId!==p.mchid)return denied;
  const enabled=()=>active()&&now()<until-960000;
  const merchant={appid,mchid:p.mchid,env,notifyUrl:p.url,enabled,
    platform:{publicKey:require("node:crypto").createPublicKey(publicKey),serial:e.wxPayPublicKeyId,apiV3Key:Buffer.from(e.apiV3Key)},
    createSdk:()=>new WxPay({appid,mchid:p.mchid,serial_no:e.merchantSerialNumber,key:e.apiV3Key,privateKey:e.privateKey,publicKey}),
    async request(url,opts){
      if(!active())throw Error();
      if(url.endsWith("/jsapi")){
        const b=JSON.parse(opts.body);
        if(!enabled()||b.amount.total!==1||Date.parse(b.time_expire)>until||
          !guest(sha([appid,env,b.payer.openid].join(":"))))throw Error();
        const gate=cloud.database().collection(table);
        const r=await gate.where({_id:"single",used:false}).update({data:{used:true,order:b.out_trade_no}});
        if(r.stats.updated!==1||!enabled())throw Error();
      }
      if(url.endsWith("/domestic/refunds")&&opts.method==="POST"){
        const b=JSON.parse(opts.body);
        if(actor!==owner||b.amount.total!==1||b.amount.refund!==1||b.amount.currency!=="CNY")throw Error();
        const gate=cloud.database().collection(table);
        const {data}=await gate.where({kind:"order","value.transaction_id":b.transaction_id,
          "value.refund.out_refund_no":b.out_refund_no}).limit(2).get();
        if(data.length!==1||!guest(data[0].value.openid)||data[0].value.due!==1||!active())throw Error();
        const r=await gate.where({_id:"single",used:true,order:data[0].value.out_trade_no,returned:false})
          .update({data:{returned:true}});
        if(r.stats.updated!==1||!active())throw Error();
      }
      return fetch(url,opts);
    }};
  return privateEntry(host,cartBackend({...host,merchant,allowOrders:enabled,allowPickup:active,allowRefund:active,readCatalog:async()=>catalog}))(event);
};

exports.listen=async(p,cloud)=>{
  const server=require("node:http").createServer(async(req,res)=>{
    let code=403,reply=denied;
    try{
      const chunks=[];let size=0;
      for await(const b of req){if((size+=b.length)>500000)throw Error();chunks.push(b);}
      let d=JSON.parse(Buffer.concat(chunks));
      const notice=d._action==="p5_notice";
      if(notice)d={_action:"cart_notice",body:d.body,headers:d.headers};
      if(req.method==="POST"&&(notice||["cart_customer","cart_timer"].includes(d._action))){
        reply=await exports.run(p,d,null,cloud);
        code=notice&&reply.code!=="SUCCESS"?500:200;
      }
    }catch{code=500;reply={unavailable:true};}
    res.writeHead(code,{"Content-Type":"application/json","Cache-Control":"no-store"});
    res.end(JSON.stringify(reply));
  });
  server.listen(9000,"0.0.0.0");
};
