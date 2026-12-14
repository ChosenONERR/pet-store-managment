const key = "petstar:huanchang:cart:v1";
const $ = id => document.getElementById(id);
const currency = cents => "¥" + (cents / 100).toFixed(2);
const unit = p => Math.round((p?.discountPrice ?? p?.originalPrice ?? 0) * 100);
const validId = /^p-\d{39}$/;
const maxLines = 100;

export function readLines(raw) {
  const result = new Map();
  try {
    const rows = JSON.parse(raw);
    if (!Array.isArray(rows)) return result;
    for (const line of rows.slice(0, maxLines)) {
      if (!Array.isArray(line)) continue;
      const [id, count] = line;
      if (typeof id === "string" && validId.test(id) && Number.isInteger(count) && count > 0 && count <= 9999)
        result.set(id, count);
    }
  } catch { /* Invalid site storage should never block browsing. */ }
  return result;
}

export function lineStatus(product, count) {
  if (product === undefined) return "核价中";
  if (product === false) return "读取失败";
  if (!product) return "已下架";
  if (product.inStock === false || product.quantity === 0) return "缺货";
  if (!product.inStock || !Number.isInteger(product.quantity)) return "库存待确认";
  if (!unit(product)) return "价格待确认";
  if (product.minimum !== undefined && (!Number.isSafeInteger(product.minimum) ||
      product.minimum < 2 || product.minimum > 9999)) return "起购数待确认";
  if (product.minimum > product.quantity) return "库存不足起购量";
  if (count < product.minimum) return product.minimum + (product.stripsPerBox ? " 条" : " 件") + "起购，暂不计价";
  return count > product.quantity ? "库存不足，请减少数量" : "";
}

export function nextCount(product, count) {
  return Math.max(count + 1, product?.minimum ?? 1);
}

export function createCart({ element, button, thumbnail }) {
  const cache = new Map();
  const loading = new Map();
  const basket = $("basket"), sheet = $("cart"), lines = $("cart-lines");
  let storage, quantities = new Map(), timer;
  try {
    storage = window.localStorage;
    quantities = readLines(storage.getItem(key));
  } catch { storage = null; }

  function message(text, error = false) {
    clearTimeout(timer);
    const notice = $("notice");
    const dialog = document.querySelector("dialog[open]");
    (error && dialog ? dialog : document.body).append(notice);
    notice.textContent = text;
    notice.hidden = false;
    timer = setTimeout(() => { notice.hidden = true; }, 2300);
  }

  function product(id) {
    if (!loading.has(id)) loading.set(id, (async () => {
      try {
        const response = await fetch("/api/product/" + id, { cache: "no-store" });
        if (response.status === 404) return null;
        if (!response.ok) return false;
        const data = await response.json();
        return data?.id === id ? data : false;
      } catch { return false; }
      finally { loading.delete(id); }
    })());
    return loading.get(id);
  }

  function refresh() {
    for (const id of quantities.keys()) {
      cache.delete(id);
      product(id).then(data => {
        if (!quantities.has(id)) return;
        cache.set(id, data);
        render();
      });
    }
    render();
  }

  function sync() {
    if (storage) {
      try { quantities = readLines(storage.getItem(key)); }
      catch { storage = null; }
    }
  }

  function save() {
    try {
      if (storage) storage.setItem(key, JSON.stringify([...quantities]));
    } catch { storage = null; }
    render();
  }

  async function add(id, increment = false) {
    if (!validId.test(id)) return false;
    const data = await product(id);
    sync();
    if (increment && !quantities.has(id)) return false;
    cache.set(id, data);
    const count = nextCount(data, quantities.get(id) ?? 0);
    const reason = lineStatus(data, count);
    if (reason || count > 9999 || (!quantities.has(id) && quantities.size >= maxLines)) {
      message(reason || "购物车已满，请先整理", true);
      render();
      return false;
    }
    quantities.set(id, count);
    save();
    if (!increment) message((data.minimum ? "购物车已有 " + count + (data.stripsPerBox ? " 条" : " 件") : "已加入购物车")
      + (storage ? "" : "，仅本页临时保存"));
    return true;
  }

  function change(id, delta) {
    sync();
    if (!quantities.has(id)) return refresh();
    const next = delta === null ? 0 : quantities.get(id) + delta;
    if (next <= 0) quantities.delete(id);
    else quantities.set(id, next);
    save();
  }

  function render() {
    let total = 0, count = 0, excluded = 0;
    const rows = [];
    for (const [id, qty] of quantities) {
      const p = cache.get(id);
      const warning = lineStatus(p, qty);
      count += qty;
      if (warning) excluded += qty;
      else total += unit(p) * qty;
      if (!sheet.open) continue;
      const row = element("li", "cart-line");
      const copy = element("div", "cart-copy");
      const name = element("b", "row-name", p?.name || "商品");
      const extra = element("small", "fine", [p?.spec, p?.code, p?.boxLabel || (p?.minimum && p.minimum + " 件起购")].filter(Boolean).join(" · "));
      const price = element("strong", "cart-price", warning || currency(unit(p) * qty));
      if (!warning && qty > 1) price.append(element("small", "fine", "  （" + currency(unit(p)) + " × " + qty + (p.stripsPerBox ? " 条" : "") + "）"));
      const tools = element("div", "stepper");
      const minus = button("", "−"), plus = button("", "+"), remove = button("remove", "移除");
      const next = nextCount(p, qty);
      plus.disabled = Boolean(lineStatus(p, next)) || qty >= 9999;
      minus.disabled = qty <= p?.minimum;
      minus.setAttribute("aria-label", minus.disabled ? "已到起购量，可移除" : "减少一件");
      plus.setAttribute("aria-label", next > qty + 1 ? "补到起购量" : "增加一件");
      minus.onclick = () => change(id, -1);
      plus.onclick = () => { void add(id, true); };
      remove.onclick = () => change(id, null);
      tools.append(remove, minus, element("span", "", qty), plus);
      copy.append(name, extra, price);
      if (p === false) {
        const retry = button("want", "重新读取");
        retry.onclick = refresh;
        copy.append(retry);
      }
      row.append(thumbnail(p || {}), copy, tools);
      rows.push(row);
    }
    const sum = (excluded ? "可计价 " : "预计合计 ") + currency(total);
    basket.hidden = !count;
    $("basket-count").textContent = count + " 件";
    $("basket-total").textContent = sum;
    if (!sheet.open) return;
    $("memory").textContent = (storage ? "仅保存在当前浏览器，不下单、不占库存。" : "浏览器未允许保存，仅本页有效。")
      + (excluded ? excluded + " 件暂未计入。" : "");
    $("cart-sum").textContent = sum;
    lines.replaceChildren(...rows);
    if (!count) sheet.close();
  }

  basket.onclick = () => { sync(); sheet.showModal(); refresh(); };
  $("clear-cart").onclick = () => {
    if (window.confirm("清空这个浏览器里的购物车？")) {
      quantities.clear();
      save();
    }
  };
  sheet.onclick = event => { if (event.target === sheet) sheet.close(); };
  window.addEventListener("storage", event => {
    if (storage && (!event.key || event.key === key)) { sync(); refresh(); }
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) { sync(); refresh(); }
  });
  refresh();
  return { add };
}
