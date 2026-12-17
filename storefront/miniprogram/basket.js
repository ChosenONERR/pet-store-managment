const { find } = require("./sample");
function show(item) {
  const money = item.discountPrice || item.originalPrice;
  return { ...item, price: money ? money.toFixed(2) : "",
    note: !item.inStock ? "暂时缺货" : !money ? "价格待确认" :
      item.shortStock || item.quantity < item.minimum ? "库存不足起购量" : "" };
}
function cart(rows, lookup = find, snapshots = {}, unchecked = new Set()) {
  const lines = [];
  for (const id of Object.keys(rows || {})) {
    const item = lookup(id), qty = rows[id];
    if (!Number.isSafeInteger(qty) || qty < 1 || qty > 9999) continue;
    const old = snapshots[id];
    if (!item) {
      const stale = item !== null;
      const price = old?.discountPrice || old?.originalPrice;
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
    lines.push({ ...line, qty, note, below });
  }
  return summarize(lines, unchecked);
}
function summarize(rows, unchecked) {
  let cents = 0, count = 0, units = 0, selected = 0, savings = 0, estimated = 0, pending = 0;
  let canEstimate = true, offline = false;
  const lines = rows.map(row => {
    const disabled = !!row.note && !row.stale;
    return { ...row, disabled, checkedItem: !disabled && !unchecked.has(row.id) };
  });
  let eligible = 0;
  for (const row of lines) {
    const { qty, originalPrice, discountPrice } = row;
    units += qty;
    if (!row.disabled) eligible += qty;
    if (row.stale) offline = true;
    if (!row.checkedItem) continue;
    selected += qty;
    const price = discountPrice || originalPrice;
    if (row.note) {
      if (row.stale) pending++;
      if (row.stale && price && row.validQty === qty) estimated += Math.round(price * 100) * qty;
      else canEstimate = false;
      continue;
    }
    cents += Math.round(price * 100) * qty;
    count += qty;
    if (row.deal && originalPrice)
      savings += (Math.round(originalPrice * 100) - Math.round(discountPrice * 100)) * qty;
  }
  return { lines, count, units, selected, allSelected: eligible > 0 && selected === eligible, pending, offline,
    savings: (savings / 100).toFixed(2), original: ((cents + savings) / 100).toFixed(2),
    estimate: pending && canEstimate ? ((cents + estimated) / 100).toFixed(2) : "",
    total: (cents / 100).toFixed(2) };
}
function byShelf(lines) {
  const shelf = item => [1,2,3,4,5,6].includes(item.shelf) ? item.shelf : 7;
  const code = item => Number(String(item.code || "").replace(/^kw/i,"")) || 10000;
  const sorted = lines.slice().sort((a,b) => shelf(a)-shelf(b) || code(a)-code(b));
  return sorted.map((item,i) => ({ ...item, groupTitle:i && shelf(sorted[i-1])===shelf(item)
    ? "" : shelf(item)===7 ? "货架待确认" : item.shelf+"号货架" }));
}
function shoppingList(result) {
  if (!result.count || result.pending || result.checking) return "";
  const picked = result.lines.filter(row => row.checkedItem && !row.note);
  const rows = (result.grouped ? byShelf(picked) : picked).map((item, index) => {
    const unit = item.stripsPerBox ? "条" : "件";
    return (result.grouped && item.groupTitle ? "【"+item.groupTitle+"】\n" : "") + (index + 1) + ". " + item.name + "（货号 " + (item.code || "待确认") + "）"
      + (item.spec || "") + " × " + item.qty + unit + " · ¥" + item.price + "/" + unit;
  });
  return ["你好，我想购买以下商品：", ...rows, "共 " + result.count + " 件，预计合计 ¥" + result.total].join("\n");
}
module.exports = { show, cart, summarize, shoppingList, byShelf };
