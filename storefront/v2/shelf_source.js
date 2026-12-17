// Copied as mini/source.js only in the isolated cloud build.
const idPattern = /^p-\d{39}$/;
const environment = "";
const requireStock = false;
let initialized = false;
let version, newest = 0, serial = 0;
const previews = new Map(), details = new Map(), inflight = new Map();
function timeLabel(result) {
  if (!Number.isSafeInteger(result.updatedAt)) return result.batch;
  return new Date(result.updatedAt + 28800000).toISOString().slice(0,16).replace("T"," ");
}
function recent(cache, id) {
  const hit = cache.get(id);
  return hit && hit.until > Date.now() && hit.item.revision === version ? hit.item : null;
}

async function query(data) {
  if (!environment || !wx.cloud) throw Error("尚未连接微信云开发");
  if (!initialized) {
    wx.cloud.init({ env: environment, traceUser: false });
    initialized = true;
  }
  const ticket = ++serial;
  const { result } = await wx.cloud.callFunction({ name: "shelf", data });
  if (!/^[a-f0-9]{64}$/.test(result?.revision) || !/^\d{4}-\d\d-\d\d$/.test(result.batch))
    throw Error("未能核对货架版本");
  if (ticket < newest && result.revision !== version) throw Error("货架版本已切换");
  newest = Math.max(newest, ticket);
  if (version !== result.revision) {
    previews.clear(); details.clear(); inflight.clear();
    version = result.revision;
  }
  return result;
}

function product(p, revision) {
  const price = p?.discountPrice || p?.originalPrice;
  if (!idPattern.test(p?.id) || typeof p.name !== "string" || typeof p.inStock !== "boolean" ||
      (requireStock && (!Number.isSafeInteger(p.quantity) || p.quantity < 0 || p.inStock !== (p.quantity > 0))) ||
      !Number.isFinite(price) || price <= 0 || price > 99999 ||
      (p.minimum != null && (!Number.isSafeInteger(p.minimum) || p.minimum < 2 || p.minimum > 9999)))
    throw Error("商品无效");
  return { ...p, stockOnly: true, revision };
}

function remember(p, result) {
  const item = product(p, result.revision);
  item.updated = timeLabel(result);
  const until = Date.now() + 60000;
  if (Array.isArray(item.variants)) {
    const variants = item.variants.filter(v => v.name).map(v => product(v, result.revision));
    item.variants = item.variants.map(({ id, spec, inStock }) => ({ id, spec, inStock }));
    for (const variant of variants) {
      if (!variant.thumb && recent(previews, variant.id)) continue;
      previews.set(variant.id, { until, item:{ ...variant, variants:item.variants, updated:item.updated } });
    }
    previews.set(item.id, { until, item });
  }
  return item;
}

const shelf = {
  peek(id) { return recent(details, id) || recent(previews, id); },
  async quote(ids, photos = false) {
    const result = await query({ action:"quote", ids, photos });
    if (!Array.isArray(result.items) || result.items.length !== ids.length) throw Error("清单不完整");
    return new Map(ids.map((id,i) => {
      const p = result.items[i];
      if (p === null) return [id,null];
      if (p?.id !== id) throw Error("清单不符");
      return [id,product(p,result.revision)];
    }));
  },
  local: true, store: true, cartKey: "petstar:shelf:" + environment + ":v1",
  async list({ q = "", category = "", offset = 0, mode = "" } = {}) {
    const page = await query({ action: "list", q, category, offset, mode });
    if (!Array.isArray(page.items) || page.items.length > 5 || !Array.isArray(page.categories) ||
        !(page.nextOffset === null || page.nextOffset === offset + 5 && page.items.length === 5))
      throw Error("商品分页无效");
    return { ...page, batch:timeLabel(page), items: page.items.map(p => remember(p, page)) };
  },
  async detail(id) {
    if (!idPattern.test(id)) throw Error("商品标识无效");
    const hit = recent(details, id);
    if (hit) return hit;
    if (inflight.has(id)) return inflight.get(id);
    const request = query({ action: "detail", id }).then(result => {
      const { item } = result;
      if (item === null) return null;
      if (item?.id !== id || !Array.isArray(item.variants) || !Array.isArray(item.gallery))
        throw Error("规格不符");
      const full = remember(item, result);
      details.set(id, { item:full, until:Date.now()+60000 });
      return full;
    });
    inflight.set(id, request);
    try { return await request; }
    finally { if (inflight.get(id) === request) inflight.delete(id); }
  }
};

// Temporary image links live in page memory only, never in saved shopping lists.
async function photo(url) {
  return typeof url === "string" && url.startsWith("https://") ? url : "";
}
function thumbnails(page, field, rows, offset = 0) {
  const patch = {};
  rows.forEach(({ thumb }, i) => {
    if (thumb?.startsWith("https://")) patch[field + "[" + (offset+i) + "].photo"] = thumb;
  });
  if (Object.keys(patch).length) page.setData(patch);
}
module.exports = { selectSource: () => shelf, idPattern, photo, thumbnails };
