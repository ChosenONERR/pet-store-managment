// Shared server pricing and an isolated in-memory rehearsal. No network or SDK.
// The host supplies verified identities, approved batches and individual grants.
import {randomUUID} from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import unit from "./checkout_unit.js";
import {cents, quote, validateTerms} from "./checkout_coupons.mjs";
import {reconcilePayment} from "./checkout_p5_reconcile.mjs";

const lifetime = 15 * 60 * 1000;
const text = s => typeof s === "string" && !!s.trim() && s === s.trim();
const positive = n => Number.isSafeInteger(n) && n > 0;
const compare = (a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const denied = "结算单不存在或不可访问";
const changed = "商品或优惠已变化，请重新核对";

export function priceItems(batch, lines, time, maxAge) {
  if (batch?.approved !== true || !text(batch.revision) || !positive(batch.at) ||
      batch.at > time || time - batch.at >= maxAge) throw Error("商品资料待更新");
  if (!Array.isArray(lines) || !lines.length || lines.length > 100) throw Error("请重新选择商品");
  const seen = new Set();
  let original = 0, subtotal = 0;
  const items = Array.from(lines, row => {
    const {id,qty} = row ?? {};
    if (!text(id) || seen.has(id)) throw Error("请重新选择规格");
    seen.add(id);
    const item = batch.find(id);
    if (!item || item.id !== id || !text(item.name) || item.inStock !== true || item.shortStock)
      throw Error("商品已下架或缺货");
    const minimum = item.minimum ?? 1;
    if (!positive(minimum) || !positive(qty) || qty < minimum ||
        !positive(item.quantity) || qty > Math.min(9999,item.quantity)) throw Error("请核对购买数量");
    const price = cents(item.discountPrice ?? item.originalPrice);
    const regular = cents(item.originalPrice ?? item.discountPrice);
    if (!positive(price) || !positive(regular) || price > regular) throw Error("商品价格待核对");
    original += regular * qty;
    subtotal += price * qty;
    return {id,qty,name:item.name,brand:item.brand ?? "",spec:item.spec ?? "",code:item.code,
      unit:unit(item),minimum,stripsPerBox:item.stripsPerBox ?? null,price,regular};
  }).sort(compare);
  if (subtotal > 999999999) throw Error("订单金额超出范围");
  return {revision:batch.revision,lines:items,original,subtotal};
}

// Each grant represents ONE issued coupon with immutable terms. The map entry
// remains occupied after redemption; only a confirmed close frees it.
export function orderRehearsal({appid,mchid,maxDue,maxAge,catalog,grants,now = Date.now,snapshot}) {
  if (!text(appid) || !text(mchid) || !positive(maxDue) || !positive(maxAge))
    throw Error("缺少商户或限额设置");
  // Only the private test adapter supplies a snapshot, never a client event.
  const state = snapshot === undefined
    ? {occupied:[],transactions:[],drafts:[],orders:[]} : structuredClone(snapshot);
  const wallet = new Map(), occupied = new Map(state.occupied), transactions = new Map(state.transactions);
  const drafts = new Map(state.drafts), orders = new Map(state.orders);
  function snapshotState() {
    return structuredClone({occupied:[...occupied],transactions:[...transactions],
      drafts:[...drafts],orders:[...orders]});
  }
  for (const {id,openid,terms} of structuredClone(grants)) {
    if (!text(id) || wallet.has(id) || !text(openid) || validateTerms(terms)) throw Error("券记录异常");
    wallet.set(id,{...terms,id,tickets:[{user:openid}]});
  }
  function clock() {
    const time = now();
    if (!positive(time) || !positive(time + lifetime)) throw Error("时间异常");
    return time;
  }
  function billFor(openid,lines,time) {
    const goods = priceItems(catalog(),lines,time,maxAge);
    const available = [...wallet.values()].filter(c => !occupied.has(c.id) &&
      c.tickets[0].user === openid).sort(compare);
    const best = quote(goods.subtotal,available,openid,time);
    if (!positive(best.due) || best.due > maxDue) throw Error("超过本次允许支付金额");
    return {...goods,discounts:best.lines,due:best.due};
  }
  function own(map,openid,id) {
    const row = map.get(id);
    if (!text(openid) || !row || row.openid !== openid) throw Error(denied);
    return row;
  }
  function view(order,time = clock()) {
    const {out_trade_no:id,status,bill,until,review,cancelRequested} = order;
    const result={id,status:review ? "review" : status,bill:structuredClone(bill),until,
      confirming:status === "pending" && (cancelRequested === true || time >= until)};
    if (result.status==="paid") {
      const proof=order.confirmation;
      if (!proof || proof.orderId!==id || proof.transaction!==order.transaction_id ||
          transactions.get(proof.transaction)!==id || proof.payer!==order.openid ||
          order.appid!==appid || order.mchid!==mchid || proof.amount!==order.due ||
          proof.amount!==bill.due || proof.currency!=="CNY" || proof.currency!==order.currency ||
          !positive(proof.confirmedAt) || bill.discounts.some(line=>occupied.get(line.id)!==id)) {
        result.status="review";
      } else {
        const {orderId,amount,currency,confirmedAt}=proof;
        result.receipt={orderId,amount,currency,confirmedAt};
      }
    }
    return result;
  }
  function preview(openid,lines) {
    if (!text(openid)) throw Error(denied);
    const time = clock(), bill = billFor(openid,lines,time);
    const key = randomUUID(), until = time + lifetime;
    const cart = JSON.stringify(bill.lines.map(({id,qty}) => [id,qty]));
    // Reserve a server-only number in the draft checkpoint, before any merchant
    // call. A worker that loses the submit response must reconstruct the same ID.
    drafts.set(key,{openid,bill,until,cart,merchantRef:randomUUID().replaceAll("-","")});
    return {key,bill:structuredClone(bill),until};
  }

  // Only the server orchestrator may consume "intent"; only "order" goes to the buyer.
  // A repeated submission never emits another payment instruction, even after timeout.
  function submit(openid,key,minRemaining=0) {
    const draft = own(drafts,openid,key);
    if (draft.abandoned) throw Error("结算已撤销，请重新核对");
    if (draft.order) return {order:view(orders.get(draft.order))};
    const time = clock();
    if (draft.until-time <= minRemaining) throw Error("结算已过期，请重新核对");
    const bill = billFor(openid,draft.bill.lines,time);
    if (!isDeepStrictEqual(bill,draft.bill)) throw Error(changed);
    const {cart} = draft;
    for (const prior of orders.values()) {
      if (prior.openid === openid && prior.cart === cart && (prior.status === "pending" || prior.review))
        throw Error("相同商品有待确认订单，请先查单");
    }
    const id = draft.merchantRef;
    if (!/^[a-f0-9]{32}$/.test(id) || orders.has(id)) throw Error("请重新核对结算");
    const order = {appid,mchid,openid,out_trade_no:id,status:"pending",createdAt:time,until:draft.until,
      currency:"CNY",due:bill.due,bill,cart};
    // Synchronous in-memory commit only. A persistent adapter needs one transaction
    // for the draft, competing cart submissions, order and individual ticket holds.
    orders.set(id,order);
    for (const line of bill.discounts) occupied.set(line.id,id);
    linkDrafts(order);
    return {order:view(order,time),intent:{appid,mchid,out_trade_no:id,payer:{openid},
      amount:{total:bill.due,currency:order.currency},until:order.until}};
  }
  // Include pages opened while WeChat was still confirming the first payment.
  // A different quote cannot silently inherit this order's amount.
  function linkDrafts({openid,cart,bill,out_trade_no:id}) {
    for (const other of drafts.values()) {
      if (other.abandoned || other.order || other.openid !== openid || other.cart !== cart) continue;
      if (isDeepStrictEqual(other.bill,bill)) other.order = id;
      else other.abandoned=true;
    }
  }
  // Recover a lost submit response without submitting again. The draft read
  // and invalidation must share the submit transaction in persistent storage.
  function resolveDraft(openid,key) {
    const draft=own(drafts,openid,key);
    if (draft.order) return draft.order;
    draft.abandoned=true;
    return null;
  }
  function cancel(openid,id) {
    const order = own(orders,openid,id);
    if (order.status === "pending") order.cancelRequested = true;
    return view(order);
  }

  // Trusted query path only, never dispatched from the client. A conflict freezes
  // the order for review without undoing a previously recorded payment.
  function applyVerifiedQuery(id,query,notifiedTransaction,conflictingNotices=false) {
    const order = orders.get(id);
    if (!order) throw Error(denied);
    if (order.review) return {action:"manual_review",reason:order.review};
    const confirmedAt=clock();
    let result = reconcilePayment(order,query,confirmedAt);
    if (notifiedTransaction && ((conflictingNotices && query) || query?.trade_state==="CLOSED" ||
        (query?.trade_state==="SUCCESS" && query.transaction_id!==notifiedTransaction)))
      result = {action:"manual_review",reason:"notice_conflict"};
    if (result.action === "pay_and_redeem" && transactions.has(result.transaction_id))
      result = {action:"manual_review",reason:"transaction_reused"};
    if (["pay_and_redeem","close_and_release"].includes(result.action) &&
        order.bill.discounts.some(line => occupied.get(line.id) !== id))
      result = {action:"manual_review",reason:"coupon_hold"};
    switch (result.action) {
      case "pay_and_redeem":
        transactions.set(result.transaction_id,id);
        order.transaction_id = result.transaction_id;
        // Only a verified successful query reaches this branch. Never store raw reports.
        order.confirmation={orderId:query.out_trade_no,transaction:result.transaction_id,
          payer:query.payer.openid,amount:query.amount.payer_total,currency:query.amount.payer_currency,confirmedAt};
        order.status = "paid";
        linkDrafts(order);
        break;
      case "close_and_release":
        for (const line of order.bill.discounts) occupied.delete(line.id);
        order.status = "closed";
        break;
      case "manual_review":
        order.review = result.reason;
        break;
    }
    return result;
  }
  return {preview,submit,resolveDraft,cancel,status:(openid,id) => view(own(orders,openid,id)),applyVerifiedQuery,snapshotState};
}
