const { find } = require("./sample");
function show(item) {
  const money = item.discountPrice || item.originalPrice;
  return { ...item, price: money ? money.toFixed(2) : "",
    note: !item.inStock ? "暂时缺货" : !money ? "价格待确认" :
      item.shortStock || item.quantity < item.minimum ? "库存不足起购量" : "" };
}
function cart(rows, lookup = find) {
  let cents = 0, count = 0;
  const lines = [];
  for (const id of Object.keys(rows || {})) {
    const item = lookup(id), qty = rows[id];
    if (!Number.isSafeInteger(qty) || qty < 1 || qty > 9999) continue;
    if (!item) {
      if (lookup !== find) lines.push({ id, qty, name: "不可计价商品",
        note: item === null ? "已下架" : "核价失败，请重试" });
      continue;
    }
    const line = show(item);
    const below = !line.note && qty < item.minimum;
    const note = line.note || (below ? item.minimum + (item.stripsPerBox ? " 条" : " 件") + "起购，暂不计价" : qty > item.quantity ? "余量不足" : "");
    if (!note) {
      cents += Math.round((item.discountPrice || item.originalPrice) * 100) * qty;
      count += qty;
    }
    lines.push({ ...line, qty, note, below });
  }
  return { lines, count, total: (cents / 100).toFixed(2) };
}
module.exports = { show, cart };
