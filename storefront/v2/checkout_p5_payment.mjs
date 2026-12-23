// Local only: injected mock transport and transient test keys. No HTTP listener,
// platform credentials, live adapter, persistent storage or background timer.
import {orderRehearsal} from "./checkout_p5_orders.mjs";
import {caller} from "./shelf_caller.cjs";
import {launchParams,verifiedBody,verifiedNotice} from "./checkout_p5_wechat.mjs";

const margin=65000;
const retryDelays=[2000,5000,10000,30000,60000];

export function paymentRehearsal({shop,platform,testKey,exchange,enabled=()=>false,
  now=Date.now,snapshot,timeoutMs=3000}) {
  const {appid,mchid}=shop;
  if (appid!=="fake-app" || mchid!=="fake-shop") throw Error("仅限模拟商户");
  const orders=orderRehearsal({...shop,now,snapshot:snapshot?.book});
  const sessions=new Map(structuredClone(snapshot?.sessions??[]));
  const busy=new Set();

  // Only in-memory copies for restart tests. No private keys or raw packets.
  function checkpoint() {
    return {book:orders.snapshotState(),sessions:structuredClone([...sessions])};
  }
  function current(s) {
    return orders.status(s.owner,s.id);
  }
  function canLaunch(s) {
    const order=current(s);
    return enabled()===true && order.status==="pending" && !order.confirming &&
      now()<order.until && !s.hinted;
  }
  async function request(kind,body,subject) {
    let timer;
    try {
      const timeout=new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(Error("模拟超时")),timeoutMs);
      });
      const packet=await Promise.race([exchange(kind,structuredClone(body),subject),timeout]);
      const data=verifiedBody(packet,platform,now());
      if (kind==="close") return packet.status===204 && data===null ? {accepted:true} : null;
      return packet.status===200 ? data : null;
    } catch {
      return null; // timeout, malformed or unsigned: unknown, never "not paid"
    } finally {
      clearTimeout(timer);
    }
  }
  function schedule(s) {
    s.next=now()+retryDelays[Math.min(s.attempts++,retryDelays.length-1)];
  }
  async function reconcile(s) {
    const target={mchid,out_trade_no:s.id};
    const result=await request("query",target);
    const {action}=orders.applyVerifiedQuery(s.id,result,s.hinted,s.conflicting);
    if (s.late && (!result || result.trade_state==="NOTPAY")) {
      schedule(s);
    } else if (current(s).status!=="pending") {
      s.late=false;
      delete s.prepay;
      s.next=null;
    } else if (action==="request_close" && !s.hinted) {
      // Even a signed 204 is not a release. Query again after the close attempt.
      await request("close",target);
      s.next=now()+retryDelays[0];
    } else {
      schedule(s);
    }
    return action;
  }
  async function processOrder(s,pay,subject) {
    if (busy.has(s.id) || (current(s).status!=="pending" && !s.late)) return {order:current(s)};
    busy.add(s.id);
    try {
      if (s.attempted || !pay) {
        const action=await reconcile(s);
        if (!pay || action!=="wait") return {order:current(s)};
      }
      if (!canLaunch(s)) return {order:current(s)};
      if (!s.prepay) {
        const {until,...requestFields}=s.intent;
        if (until-now()<=margin) return {order:current(s)};
        // Reserve this exact merchant order before awaiting the response. If lost,
        // a retry first needs verified NOTPAY; never replace the order number.
        s.attempted=true;
        schedule(s);
        const reply=await request("prepay",{...requestFields,description:"模拟门店自提",
          notify_url:"https://example.invalid/simulation",
          time_expire:new Date(Math.floor(until/1000)*1000).toISOString().replace(".000Z","+00:00")},subject);
        if (typeof reply?.prepay_id!=="string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(reply.prepay_id))
          return {order:current(s)};
        s.prepay=reply.prepay_id;
      }
      if (!canLaunch(s)) return {order:current(s)};
      return {order:current(s),launch:launchParams(appid,s.prepay,testKey,now())};
    } finally {
      busy.delete(s.id);
    }
  }
  // Host supplies a verified buyer. Return only this facade, never the worker.
  function customer(openid,subject) {
    if (typeof openid!=="string" || !openid.trim()) throw Error("缺少顾客身份");
    function own(id) {
      orders.status(openid,id);
      const s=sessions.get(id);
      if (!s || s.owner!==openid) throw Error("无法查看结算");
      return s;
    }
    return {
      preview(lines) {
        if (enabled()!==true) throw Error("暂停新支付");
        return orders.preview(openid,lines);
      },
      async submit(key) {
        if (enabled()!==true) throw Error("暂停新支付");
        // Don't create an order when there isn't enough time left to prepay.
        const {order,intent}=orders.submit(openid,key,margin);
        if (!intent) return {order};
        const s={id:order.id,owner:openid,intent,next:now(),attempts:0};
        sessions.set(order.id,s);
        return processOrder(s,true,subject);
      },
      resume:id=>processOrder(own(id),true,subject),
      resolve(key) {
        const id=orders.resolveDraft(openid,key);
        return id?processOrder(own(id),false):{abandoned:true};
      },
      check:id=>processOrder(own(id),false),
      status:id=>orders.status(openid,id),
      cancel(id) {
        const s=own(id);
        const view=orders.cancel(openid,id);
        if (view.status==="pending") s.next=now();
        return view;
      }
    };
  }

  // The callback only marks a known order for a verified query. A CloudBase
  // plaintext forwarding adapter must independently authenticate its source.
  function hint(data,raw) {
    const s=sessions.get(data?.out_trade_no);
    if (!s || data.appid!==appid || data.mchid!==mchid || data.trade_state!=="SUCCESS" ||
        data.payer?.openid!==s.owner || data.amount?.total!==s.intent.amount.total ||
        data.amount.payer_total!==s.intent.amount.total || data.amount.payer_currency!=="CNY" ||
        data.amount.currency!=="CNY" || data.trade_type!=="JSAPI" ||
        typeof data.transaction_id!=="string" || !data.transaction_id.trim()) return false;
    const state=current(s).status;
    if (state==="review") return false;
    if (state!=="pending") {
      if (!raw) return false;
      if (state==="paid" && s.hinted===data.transaction_id) return true;
      s.late=true;
    }
    if (raw) {
      if (s.hinted===data.transaction_id && s.next!=null) return true;
      if (s.hinted && s.hinted!==data.transaction_id) s.conflicting=true;
      else s.hinted=data.transaction_id;
    }
    s.next=now();
    return true;
  }
  function notify(packet) {
    try {
      return hint(verifiedNotice(packet,platform,now()),true);
    } catch {
      return false;
    }
  }
  async function recover() {
    for (const s of sessions.values()) {
      if (s.next!==null && s.next<=now()) await processOrder(s,false);
    }
  }
  // Only this dispatcher may handle client events. The mock host owns the
  // context and allowlist, separate from the untrusted event.
  async function dispatch(policy,cloud,context,event) {
    const denied={denied:true};
    if (policy?.appid!==appid || !policy.env || policy.access!=="members" ||
        !event || typeof event!=="object" || Array.isArray(event)) return denied;
    let wx,subject;
    try {
      wx=cloud.getWXContext();
      if (wx.ENV!==policy.env || wx.OPENID!==wx.OPENID?.trim()) return denied;
      subject=caller(policy,{getWXContext:()=>wx},context);
    } catch { return denied; }
    if (!subject) return denied;
    const client=customer(wx.OPENID,subject);
    const {action}=event;
    const key=action==="preview"?"lines":["submit","resolve"].includes(action)?"key":"id";
    if (!Object.hasOwn(event,key) || !Object.hasOwn(event,"action") ||
        Object.keys(event).length!==2) return denied;
    try {
      switch (action) {
        case "preview": return client.preview(event.lines);
        case "submit": return await client.submit(event.key);
        case "resolve": return await client.resolve(event.key);
        case "resume": case "check": case "cancel": case "status":
          return await client[action](event.id);
        default: return denied;
      }
    } catch {
      return {unavailable:true};
    }
  }
  return {customer,dispatch,notify,forwardedHint:data=>hint(data,false),recover,checkpoint};
}
