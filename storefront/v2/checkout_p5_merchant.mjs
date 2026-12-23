// Server-only protocol harness. No network client, live identity or background job.
// The host supplies the private store, clock, ephemeral keys and simulated wire.
import {createHash,randomBytes,sign} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {paymentRehearsal} from "./checkout_p5_payment.mjs";
import {verifiedBody,verifiedRefundNotice} from "./checkout_p5_wechat.mjs";
import {reconcileRefund} from "./checkout_p5_reconcile.mjs";

function check(ok) {
  if (!ok) throw Error("模拟商户请求未通过校验");
}

function signedRequest(method,path,value,serial,key,now) {
  const raw=value===undefined ? "" : JSON.stringify(value);
  const stamp=String(Math.floor(now/1000)),nonce=randomBytes(16).toString("hex");
  const message=[method,path,stamp,nonce,raw,""].join("\n");
  const signature=sign("RSA-SHA256",Buffer.from(message),key).toString("base64");
  const auth='WECHATPAY2-SHA256-RSA2048 mchid="fake-shop",nonce_str="'+nonce+
    '",timestamp="'+stamp+'",serial_no="'+serial+'",signature="'+signature+'"';
  return {method,path,raw:Buffer.from(raw),headers:{Accept:"application/json",
    "Content-Type":"application/json",Authorization:auth}};
}

export function merchantRehearsal({shop,platform,testKey,serial,store,transport,enabled=()=>false,
  now=Date.now,timeoutMs=3000}) {
  const {appid,mchid}=shop;
  const env="mock";
  check(appid==="fake-app" && mchid==="fake-shop" && typeof transport==="function");
  check(typeof serial==="string" && /^[A-F0-9]{1,64}$/.test(serial));
  check(testKey?.type==="private" && testKey.asymmetricKeyType==="rsa" &&
    testKey.asymmetricKeyDetails?.modulusLength===2048);
  check(Number.isSafeInteger(timeoutMs) && timeoutMs>0 && timeoutMs<=10000);

  // Retain the virtual prepay session only in this worker's memory.
  const sessions=new Map();
  // Store contract: load a detached revision, replace exactly that revision
  // synchronously or return false. Never send after a failed reservation.
  function open() {
    const state=structuredClone(store.read());
    check(Number.isSafeInteger(state.rev) && state.rev>=0 && Array.isArray(state.refunds));
    let stopped=false;
    const reservations=new Map(state.reservations??[]);
    // Keep the last committed revision independent of mutable refund records.
    const refunds=new Map(structuredClone(state.refunds));
    const snapshot=structuredClone(state.payment);
    for (const [id,s] of snapshot?.sessions??[]) {
      if (sessions.has(id) && s.intent.until>now()) s.prepay=sessions.get(id);
    }
    const api=paymentRehearsal({shop,platform,testKey,exchange,enabled,now,
      snapshot,timeoutMs});
    function persist() {
      if (stopped) throw Error("状态待重新读取");
      const payment=api.checkpoint();
      const active=[];
      for (const [id,s] of payment.sessions) {
        if (s.prepay && s.intent.until>now()) active.push([id,s.prepay]);
        delete s.prepay;
      }
      const next={rev:state.rev+1,payment,refunds:[...refunds],reservations:[...reservations]};
      if (isDeepStrictEqual(state.reservations??[],next.reservations) && isDeepStrictEqual(state.payment,payment) &&
          isDeepStrictEqual(state.refunds,next.refunds)) {
        if (store.read().rev!==state.rev) throw Error("状态待重新读取");
        return;
      }
      stopped=true;
      if (store.replace(state.rev,structuredClone(next))!==true) throw Error("状态待重新读取");
      if (!isDeepStrictEqual(store.read(),next)) throw Error("状态待重新读取");
      Object.assign(state,structuredClone(next));
      sessions.clear();
      for (const [id,value] of active) sessions.set(id,value);
      stopped=false;
    }
    function locked(id) {
      check(typeof id==="string" && /^[a-f0-9]{32}$/.test(id));
      const order=new Map(api.checkpoint().book.orders).get(id);
      check(order && order.out_trade_no===id && order.appid===appid && order.mchid===mchid &&
        order.currency==="CNY" && Number.isSafeInteger(order.due) && order.due>0 &&
        order.due===order.bill.due && order.due<=shop.maxDue);
      if (order.status==="paid") check(api.customer(order.openid).status(id).receipt);
      return order;
    }
    function send(method,path,body) {
      check(!stopped);
      return transport(signedRequest(method,path,body,serial,testKey,now()));
    }
    // Private local boundary. The subject comes from caller(), never a JSON field
    // or an HTTP header. It is a comparison value, not a network credential.
    function prepay({id,rev},subject) {
      const saved=store.read();
      check(saved.rev===rev && enabled()===true);
      const order=new Map(saved.payment.book.orders).get(id);
      const session=new Map(saved.payment.sessions).get(id);
      check(order && order.out_trade_no===id && order.status==="pending" &&
        !order.review && !order.cancelRequested && order.until-now()>65000 &&
        order.appid===appid && order.mchid===mchid && order.currency==="CNY" &&
        Number.isSafeInteger(order.due) && order.due>0 && order.due<=shop.maxDue &&
        order.bill.due===order.due && session?.attempted===true &&
        session.id===id && session.owner===order.openid && session.intent.payer.openid===order.openid &&
        session.intent.out_trade_no===id && session.intent.amount.total===order.due &&
        new Map(saved.reservations).get(id)>now());
      check(subject===createHash("sha256").update([appid,env,order.openid].join(":")).digest("hex"));
      return send("POST","/v3/pay/transactions/jsapi",{
        appid,mchid,description:"模拟门店自提",out_trade_no:id,
        time_expire:new Date(Math.floor(order.until/1000)*1000).toISOString().replace(".000Z","+00:00"),
        notify_url:"https://example.invalid/simulation",
        amount:{total:order.due,currency:"CNY"},payer:{openid:order.openid}
      });
    }
    function exchange(kind,input,subject) {
      const order=locked(input.out_trade_no);
      const id=order.out_trade_no;
      const path="/v3/pay/transactions/out-trade-no/"+id;
      if (kind==="query") return send("GET",path+"?mchid="+mchid);
      check(order.status==="pending" && !order.review);
      if (reservations.get(id)>now()) return null;
      reservations.set(id,now()+timeoutMs+1000);
      if (kind==="close") {
        check(order.cancelRequested || now()>=order.until);
        persist();
        const response=send("POST",path+"/close",{mchid});
        reservations.delete(id);
        return response;
      }
      check(kind==="prepay" && enabled()===true && !order.cancelRequested &&
        order.until-now()>65000 && input.payer?.openid===order.openid && input.amount?.total===order.due);
      persist();
      const response=prepay({id,rev:state.rev},subject);
      reservations.delete(id);
      return response;
    }
    // Authenticated refund messages can only expedite a query for an
    // existing approved refund. The callback itself never sends money.
    function notifyRefund(packet) {
      let data;
      try { data=verifiedRefundNotice(packet,platform,now()); }
      catch { return false; }
      const record=refunds.get(data.out_trade_no);
      if (!record || record.review || data.mchid!==mchid) return false;
      const order=locked(data.out_trade_no);
      const amount=data.amount;
      if (order.status!=="paid" || order.review || data.transaction_id!==order.transaction_id ||
          record.transaction_id!==order.transaction_id || record.amount!==order.due ||
          data.out_refund_no!==record.out_refund_no || typeof data.refund_id!=="string" ||
          !data.refund_id.trim() || (record.refund_id!=null && data.refund_id!==record.refund_id) ||
          amount?.total!==order.due || amount.refund!==record.amount ||
          amount.payer_total!==order.due || amount.payer_refund!==record.amount ||
          (amount.currency!=null && amount.currency!==order.currency)) return false;
      if (record.status==="refunded") return data.refund_status==="SUCCESS";
      if (record.status!=="processing") return false;
      if (record.noticeStatus) {
        if (record.noticeStatus!==data.refund_status) {
          record.review=true;
          record.next=null;
          persist();
          return false;
        }
        return true;
      }
      record.refund_id=data.refund_id;
      record.noticeStatus=data.refund_status;
      record.next=now();
      persist();
      return true;
    }
    // Only host-approved full refunds. An uncertain submission is never
    // repeated here: every subsequent call uses the same refund query.
    async function refund(id,approval) {
      const order=locked(id);
      check(order.status==="paid" && !order.review && order.transaction_id);
      let record=refunds.get(id);
      const create=!record;
      if (create) {
        check(approval?.orderId===id && approval.transaction_id===order.transaction_id &&
          approval.amount===order.due && approval.approved===true &&
          typeof approval.ref==="string" && /^[a-zA-Z0-9_-]{2,64}$/.test(approval.ref) &&
          ![...refunds.values()].some(r=>r.out_refund_no===approval.ref));
        record={transaction_id:order.transaction_id,out_refund_no:approval.ref,
          amount:order.due,status:"processing",checks:0};
        refunds.set(id,record);
      } else {
        if (approval) check(approval.ref===record.out_refund_no);
        if (record.status==="refunded") return {action:"unchanged"};
        if (record.review) return {action:"manual_review"};
      }
      // Persist the next query before transmission, including on a lost reply.
      const delay=[5000,15000,60000,300000];
      record.next=now()+delay[Math.min(record.checks++,delay.length-1)];
      persist();
      let timer,reply;
      const path="/v3/refund/domestic/refunds";
      try {
        const deadline=new Promise((_,reject)=>{
          timer=setTimeout(()=>reject(Error("timeout")),timeoutMs);
        });
        const request=create ? send("POST",path,{
          transaction_id:record.transaction_id,out_refund_no:record.out_refund_no,
          notify_url:"https://example.invalid/simulation/refund",
          amount:{refund:record.amount,total:order.due,currency:"CNY"}
        }) : send("GET",path+"/"+record.out_refund_no);
        const packet=await Promise.race([request,deadline]);
        reply=verifiedBody(packet,platform,now());
        if (packet.status!==200 || !reply) return {action:"query_again"};
      } catch {
        return {action:"query_again"};
      } finally {
        clearTimeout(timer);
      }
      // A verified callback or another worker may have advanced the same refund
      // while the POST was in flight. Leave the committed query schedule intact.
      if (store.read().rev!==state.rev) return {action:"query_again"};
      const decision=record.noticeStatus && reply.status!=="PROCESSING" && record.noticeStatus!==reply.status
        ? {action:"manual_review",reason:"refund_notice_conflict"}
        : reconcileRefund(order,record,reply);
      if (decision.action==="manual_review") record.review=true;
      else {
        record.refund_id=reply.refund_id;
        if (!create && decision.action==="record_refund") record.status="refunded";
      }
      if (record.review || record.status==="refunded") record.next=null;
      persist();
      // Even an immediate SUCCESS from the POST needs an independent GET.
      return create && !record.review ? {action:"query_again"} : decision;
    }
    return {api,persist,refund,notifyRefund};
  }

  async function update(action) {
    const {api,persist}=open();
    const result=await action(api);
    if (!result?.denied && result!==false) persist();
    return result;
  }
  return {
    // Host-only. Only dispatch is intended to receive authenticated client events.
    dispatch:(policy,cloud,context,event)=>policy?.env===env
      ? update(api=>api.dispatch(policy,cloud,context,event)) : Promise.resolve({denied:true}),
    notify:packet=>update(api=>api.notify(packet)),
    notifyRefund:packet=>open().notifyRefund(packet),
    async recover(){
      await update(api=>api.recover());
      for (const [id,record] of store.read().refunds) {
        if (record.status==="processing" && !record.review && record.next<=now())
          await open().refund(id);
      }
    },
    refund:(id,approval)=>open().refund(id,approval)
  };
}
