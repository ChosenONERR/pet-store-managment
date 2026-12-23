// Construct once per locked order, and invoke only on an explicit user tap.
// Never send an amount, payer, payment route or refund action from the phone.
exports.wechatCashier=function({platform,orderId}){
  if(!platform?.cloud?.callFunction||typeof platform.requestPayment!=="function"||
    typeof orderId!=="string"||!/^\w{32}$/.test(orderId))throw Error("无法打开本单收银台");
  return exports.cashier({platform,async order(op){
    const {result}=await platform.cloud.callFunction({
      name:"checkoutP5WechatOrder",data:{op,orderId}
    });
    if(result?.denied)return {state:"blocked"};
    if(!result?.state||result.state==="launch"&&op!=="start")return {state:"checking"};
    return result;
  }});
};

exports.cashier=function({platform,order,wait=ms=>new Promise(resolve=>setTimeout(resolve,ms))}){
  let running,started=false;
  async function run(){
    if(!started){
      started=true;
      try{
        const reply=await order("start");
        if(reply.state==="launch"){
          const {timeStamp,nonceStr,package:pkg,signType,paySign}=reply.launch;
          // Success, cancellation and lost callbacks all require a server query.
          await new Promise(resolve=>{
            const timer=setTimeout(resolve,60000);
            const finish=()=>{clearTimeout(timer);resolve();};
            try{platform.requestPayment({timeStamp,nonceStr,package:pkg,signType,paySign,
              success:finish,fail:finish});}catch{finish();}
          });
        }else if(reply.state!=="checking")return reply;
      }catch{ /* Unknown submission outcome. Never launch a second time. */ }
    }
    for(const delay of [0,1500,3000,5000]){
      if(delay)await wait(delay);
      try{
        const reply=await order("check");
        if(reply.state!=="checking")return reply;
      }catch{ /* Only retry reads. */ }
    }
    return {state:"checking"};
  }
  return ()=>running??(running=run().finally(()=>{running=null;}));
};
