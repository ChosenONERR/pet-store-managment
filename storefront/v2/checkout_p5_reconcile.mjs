// Offline business decisions only. A future server adapter must authenticate the
// merchant query response BEFORE calling these rules. Never pass client events.
const present = value => typeof value === "string" && !!value.trim();
const cents = value => Number.isSafeInteger(value) && value > 0;
const review = reason => ({action:"manual_review",reason});
const unchanged = Object.freeze({action:"unchanged"});

function validOrder(order) {
  return [order?.appid,order?.mchid,order?.out_trade_no,order?.openid].every(present) &&
    cents(order.due) && order.currency === "CNY";
}

// due is the locked order total in fen AFTER store coupons, not the list price.
// A close request does not release anything. Only a confirmed CLOSED can do so.
export function reconcilePayment(order, query, now) {
  if (!validOrder(order) || !Number.isSafeInteger(now) || !Number.isSafeInteger(order.until) ||
      !["pending","closed","paid"].includes(order.status)) return review("order");
  if (order.status === "paid" ? !present(order.transaction_id) : order.transaction_id != null)
    return review("transaction");
  if (!query) return {action:"query_again"};
  if (["appid","mchid","out_trade_no"].some(k => order[k] !== query[k]) ||
      (query.payer?.openid != null && query.payer.openid !== order.openid) ||
      (query.trade_type != null && query.trade_type !== "JSAPI")) return review("identity");
  if (query.amount && (query.amount.total !== order.due || query.amount.currency !== order.currency))
    return review("amount");

  switch (query.trade_state) {
    case "NOTPAY":
      if (query.transaction_id) return review("transaction");
      if (order.status !== "pending") return unchanged;
      return {action:now >= order.until || order.cancelRequested === true ? "request_close" : "wait"};
    case "CLOSED":
      if (order.status === "paid" || query.transaction_id) return review("conflicting_close");
      return order.status === "closed" ? unchanged : {action:"close_and_release"};
    case "SUCCESS": {
      if (query.payer?.openid !== order.openid || !present(query.transaction_id) ||
          query.trade_type !== "JSAPI") return review("payment_identity");
      // No assumption about third-party vouchers in the first trial.
      const amount=query.amount;
      if (!amount || amount.payer_total !== order.due || amount.payer_currency !== order.currency)
        return review("payer_amount");
      if (order.status === "closed") return review("paid_after_close");
      if (order.status === "paid")
        return order.transaction_id === query.transaction_id ? unchanged : review("different_payment");
      return {action:"pay_and_redeem",transaction_id:query.transaction_id};
    }
    case "REFUND":
      return order.status === "paid" && query.transaction_id === order.transaction_id
        ? {action:"query_refund"} : review("unexpected_refund");
    default: return review("payment_state");
  }
}

// Only an existing, owner-approved full refund. No initiation or coupon return here.
export function reconcileRefund(order, refund, query) {
  if (!validOrder(order) || order.status !== "paid" || !present(order.transaction_id) ||
      !present(refund?.out_refund_no) || refund.transaction_id !== order.transaction_id ||
      refund.amount !== order.due || !["processing","refunded"].includes(refund.status))
    return review("refund_request");
  if (!query) return {action:"query_again"};
  if (query.transaction_id !== order.transaction_id || query.out_trade_no !== order.out_trade_no ||
      query.out_refund_no !== refund.out_refund_no || !present(query.refund_id) ||
      (refund.refund_id != null && refund.refund_id !== query.refund_id)) return review("refund_identity");
  if (query.amount?.currency !== order.currency || query.amount.total !== order.due ||
      query.amount.refund !== refund.amount || query.amount.payer_total !== order.due ||
      query.amount.payer_refund !== refund.amount) return review("refund_amount");
  if (query.status === "PROCESSING")
    return refund.status === "refunded" ? unchanged : {action:"query_again"};
  if (query.status !== "SUCCESS") return review("refund_state");
  if (refund.status === "refunded") return refund.refund_id === query.refund_id ? unchanged : review("refund_identity");
  return {action:"record_refund",refund_id:query.refund_id};
}
