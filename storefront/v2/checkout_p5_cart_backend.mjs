// Private composition only. No network default, listener, deployment, or
// shared SDK instance. Never expose payment.exchange as an event dispatcher.
import {isDeepStrictEqual} from "node:util";
import {cartOrderService} from "./checkout_p5_cart_order.mjs";
import {verifiedBody,verifiedNotice} from "./checkout_p5_wechat.mjs";
import {route} from "./checkout_p5_cart_relay.mjs";
import {path as storeRoute} from "./checkout_p5_notice.mjs";
export {cartNoticeRelay} from "./checkout_p5_cart_relay.mjs";

const base="https://api.mch.weixin.qq.com/v3/pay/transactions/";
const refundUrl="https://api.mch.weixin.qq.com/v3/refund/domestic/refunds";
function check(ok){
  if(!ok)throw Error("顾客支付服务未确认");
}

async function readPacket(response){
  const headers={};
  for(const field of ["timestamp","nonce","serial","signature","signature-type"]){
    const key="wechatpay-"+field,value=response.headers.get(key);
    if(value!==null)headers[key]=value;
  }
  let size=0;
  const parts=[];
  if(response.body)for await(const chunk of response.body){
    size+=chunk.length;
    check(size<=256*1024);
    parts.push(chunk);
  }
  return {status:response.status,headers,raw:Buffer.concat(parts)};
}

// createSdk must construct a fresh private wechatpay-node-v3 client for each
// request. Its HTTP service is scoped to exactly one operation and one order.
function merchantChannel(policy,{appid,mchid,env,notifyUrl,platform,createSdk,request,enabled},now,allowRefund){
  const callback=policy.collection==="checkout_p5_cart_store01"?storeRoute:route;
  check(policy.appid===appid&&policy.mchid===mchid&&env===policy.env&&
    typeof notifyUrl==="string"&&notifyUrl.endsWith(callback)&&new URL(notifyUrl).pathname===callback&&
    typeof createSdk==="function"&&typeof enabled==="function"&&typeof request==="function"&&
    Buffer.isBuffer(platform?.apiV3Key)&&platform.apiV3Key.length===32);
  const publicKey={serial:platform.serial,publicKey:platform.publicKey};
  async function exchange(action,input,{signal}){
    const refund=action==="refund",lookup=action==="refundQuery";
    const ref=refund||lookup?input.out_refund_no:input.out_trade_no;
    check(/^[a-f0-9]{32}$/.test(ref)&&input.mchid===mchid&&["prepay","query","close","refund","refundQuery"].includes(action));
    const prepay=action==="prepay",query=action==="query"||lookup;
    const url=refund?refundUrl:lookup?refundUrl+"/"+ref:
      prepay?base+"jsapi":base+"out-trade-no/"+ref+(query?"?mchid="+mchid:"/close");
    const expected=refund?{transaction_id:input.transaction_id,out_refund_no:ref,
      amount:{total:input.amount,refund:input.amount,currency:"CNY"}}:
      prepay?structuredClone(input):query?undefined:{mchid};
    if(refund)check(allowRefund()===true&&typeof input.transaction_id==="string"&&input.transaction_id.trim()&&
      Number.isSafeInteger(input.amount)&&input.amount>0&&input.amount<=policy.maxDue);
    if(prepay)check(enabled()===true&&input.appid===appid&&input.notify_url===notifyUrl&&
      input.amount.currency==="CNY"&&Number.isSafeInteger(input.amount.total)&&
      input.amount.total>0&&input.amount.total<=policy.maxDue&&input.payer.openid);
    const sdk=createSdk();
    check(sdk.appid===appid&&sdk.mchid===mchid);
    let packet,sent=false;
    async function send(method,target,body,headers){
      check(!sent&&!signal.aborted&&target===url&&method===(query?"GET":"POST")&&
        isDeepStrictEqual(body,expected)&&(!prepay||enabled()===true)&&(!refund||allowRefund()===true));
      sent=true;
      const response=await request(url,{method,headers,signal,redirect:"error",
        ...(body?{body:JSON.stringify(body)}:{})});
      if(response.status!==(action==="close"?204:200)){
        await response.body?.cancel();
        throw Error("微信应答未确认");
      }
      packet=await readPacket(response);
      // Check the original bytes before the SDK can sign a launch payload.
      const data=verifiedBody(packet,publicKey,now());
      if(prepay)check(typeof data?.prepay_id==="string"&&/^[a-zA-Z0-9_-]{1,64}$/.test(data.prepay_id));
      return {status:packet.status,data};
    }
    sdk.createHttp({get:(url,headers)=>send("GET",url,undefined,headers),
      post:(url,body,headers)=>send("POST",url,body,headers)});
    const result=refund?await sdk.refunds(structuredClone(expected)):lookup?await sdk.find_refunds(ref):
      prepay?await sdk.transactions_jsapi(input):
      query?await sdk.query({out_trade_no:ref}):await sdk.close(ref);
    check(packet&&!signal.aborted&&result?.status===packet.status);
    return prepay?{...packet,launch:result.data}:packet;
  }
  return {appid,mchid,env,notifyUrl,platform:publicKey,enabled,exchange};
}

export function cartBackend({merchant,triggerName,now=Date.now,...options}){
  check(typeof triggerName==="string"&&triggerName.trim().length>0);
  const payment=merchantChannel(options.policy,merchant,now,options.allowRefund??(()=>false));
  const service=cartOrderService({...options,payment,now});

  // Separate, client-denied endpoints. Persist a wake-up before acknowledging;
  // don't wait for a merchant query on the five-second notification path.
  async function notice(event){
    try{
      check(event?._action==="cart_notice"&&typeof event.body==="string"&&event.body.length<=350000&&
        (event.envName===undefined||event.envName===payment.env)&&
        Object.keys(event).every(k=>["_action","body","headers","envName"].includes(k)));
      const raw=Buffer.from(event.body,"base64");
      check(raw.toString("base64")===event.body);
      const message=verifiedNotice({headers:event.headers,raw},merchant.platform,now());
      check(await service.enqueue(message)===true);
      return {code:"SUCCESS"};
    }catch{return {code:"FAIL"};}
  }
  async function timer(event){
    if(event?.Type!=="Timer"||event.TriggerName!==triggerName)return {denied:true};
    return service.tick();
  }
  return {customer:service.customer,delegated:service.delegated,notice,timer};
}
