const { find } = require("./sample");
function show(item) {
  const money = item.discountPrice || item.originalPrice;
  return { ...item, price: money ? money.toFixed(2) : "",
    note: !item.inStock ? "暂时缺货" : !money ? "价格待确认" :
      item.shortStock || item.quantity < item.minimum ? "库存不足起购量" : "" };
}
function cart(rows, lookup = find, snapshots = {}) {
  let cents = 0, count = 0, units = 0, savings = 0, estimated = 0, pending = 0, unknown = false;
  const lines = [];
  for (const id of Object.keys(rows || {})) {
    const item = lookup(id), qty = rows[id];
    if (!Number.isSafeInteger(qty) || qty < 1 || qty > 9999) continue;
    units += qty;
    const old = snapshots[id];
    if (!item) {
      const stale = item !== null;
      const price = old?.discountPrice || old?.originalPrice;
      if (stale) {
        pending++;
        if (price && old.validQty === qty) estimated += Math.round(price * 100) * qty;
        else unknown = true;
      }
      if (lookup !== find) lines.push({ ...old, id, qty, name: old?.name || "商品信息待更新",
        stale, price: stale && price ? price.toFixed(2) : "",
        note: stale ? "价格和库存待更新" : "已下架" });
      continue;
    }
    const line = show(item);
    line.changed = !!old && old.validQty > 0 && (old.discountPrice || old.originalPrice) !== (item.discountPrice || item.originalPrice);
    line.deal = !!item.discountPrice && (!item.originalPrice || item.discountPrice < item.originalPrice);
    const below = !line.note && qty < item.minimum;
    const note = line.note || (below ? item.minimum + (item.stripsPerBox ? " 条" : " 件") + "起购，暂不计价" : qty > item.quantity ? "余量不足" : "");
    if (!note) {
      cents += Math.round((item.discountPrice || item.originalPrice) * 100) * qty;
      count += qty;
      if (line.deal && item.originalPrice)
        savings += (Math.round(item.originalPrice * 100) - Math.round(item.discountPrice * 100)) * qty;
    }
    lines.push({ ...line, qty, note, below });
  }
  return { lines, count, units, pending, savings: (savings / 100).toFixed(2),
    original: ((cents + savings) / 100).toFixed(2),
    estimate: pending && !unknown && lines.every(row => !row.note || row.stale)
      ? ((cents + estimated) / 100).toFixed(2) : "",
    total: (cents / 100).toFixed(2) };
}
function shoppingList(result) {
  if (!result.units || result.pending || result.count !== result.units || result.checking)
    return "";
  const rows = result.lines.map((item, index) => {
    const unit = item.stripsPerBox ? "条" : "件";
    return (index + 1) + ". " + item.name + "（货号 " + (item.code || "待确认") + "）"
      + (item.spec || "") + " × " + item.qty + unit + " · ¥" + item.price + "/" + unit;
  });
  return ["你好，我想购买以下商品：", ...rows, "共 " + result.units + " 件，预计合计 ¥" + result.total,
    "麻烦确认一下库存、金额和自取时间，谢谢！"].join("\n");
}
module.exports = { show, cart, shoppingList };
