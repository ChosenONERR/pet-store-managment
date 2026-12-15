const sample = require("./sample");
const origin = "http://127.0.0.1:11696";
const storeMode = false; // Enabled only in the dedicated HTTPS build, never by launch parameters.
const idPattern = /^p-\d{39}$/;
const sign = origin + "/assets/sign.webp";

function request(path) {
  return new Promise((resolve, reject) => {
    wx.request({
      url: origin + path, method: "GET", timeout: 8000,
      success({ statusCode, data }) {
        if (statusCode === 404 && path.startsWith("/api/product/")) return resolve(null);
        if (statusCode !== 200 || !data || typeof data !== "object")
          return reject(Object.assign(new Error("商品读取失败"), { statusCode }));
        resolve(data);
      },
      fail: reject
    });
  });
}

function version(data) {
  if (!storeMode) return "";
  if (data.source !== "store-v1" || !/^[a-f0-9]{16}$/.test(data.revision) ||
      !Number.isSafeInteger(data.updatedAt) || data.updatedAt <= 0 ||
      new Date(data.updatedAt + 28800000).toISOString().slice(0,10) !== data.batch)
    throw Error("商品版本不符");
  return "?v=" + data.revision;
}

function product(p, suffix) {
  if (!p || !idPattern.test(p.id) || typeof p.name !== "string" || typeof p.inStock !== "boolean")
    throw new Error("商品格式不符");
  for (const price of [p.originalPrice, p.discountPrice]) {
    if (price !== null && (!Number.isFinite(price) || price <= 0 || price > 99999))
      throw new Error("价格格式不符");
  }
  const thumb = "/media/thumb/" + p.id;
  if (p.minimum !== undefined && (!Number.isSafeInteger(p.minimum) || p.minimum < 2 || p.minimum > 9999))
    throw new Error("起购数不符");
  if (p.stripsPerBox !== undefined && (p.stripsPerBox !== 5 || p.minimum !== 5 ||
      p.originalPrice !== null || !p.discountPrice || typeof p.boxLabel !== "string"))
    throw new Error("盒装价格不符");
  return { id: p.id, name: p.name, spec: p.spec, category: p.category, code: p.code, shelf: p.shelf,
    ...(p.minimum ? { minimum:p.minimum, shortStock:p.shortStock === true } : {}),
    ...(p.stripsPerBox ? { stripsPerBox:p.stripsPerBox, boxLabel:p.boxLabel } : {}),
    originalPrice: p.originalPrice, discountPrice: p.discountPrice, inStock: p.inStock,
    variantCount: p.variantCount || 1, thumb: p.thumb === thumb ? origin + thumb + suffix : "" };
}

const local = {
  local: true, sign,
  async list({ q = "", category = "", offset = 0, mode = "" } = {}) {
    const result = await request("/api/catalog?q=" + encodeURIComponent(q) + "&category="
      + encodeURIComponent(category) + "&offset=" + offset + "&mode=" + mode);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(result.batch) || !Array.isArray(result.categories)
        || !Array.isArray(result.items) || result.items.length > 5
        || !(result.nextOffset === null || Number.isSafeInteger(result.nextOffset) && result.nextOffset > offset))
      throw new Error("不是本机验收版本");
    const suffix = version(result);
    const stamp = storeMode ? new Date(result.updatedAt + 28800000).toISOString().slice(0,16).replace("T"," ") : "";
    return { items: result.items.map(item => product(item,suffix)), categories: result.categories,
      batch: stamp || result.batch, revision: suffix,
      nextOffset: result.nextOffset };
  },
  async detail(id) {
    if (!idPattern.test(id)) throw new Error("商品标识无效");
    const p = await request("/api/product/" + id);
    if (p === null) return null;
    if (p.id !== id || !Number.isSafeInteger(p.quantity) || p.quantity < 0 || p.inStock !== (p.quantity > 0))
      throw new Error("规格或库存不一致");
    const suffix = version(p);
    const gallery = p.gallery.map((path, i) => {
      if (path !== "/media/gallery/" + id + "/" + i) throw new Error("图集路径不符");
      return origin + path + suffix;
    });
    return { ...product(p,suffix), revision:suffix, quantity: p.quantity, gallery,
      variants: p.variants.filter(v => idPattern.test(v.id)).map(v => ({ id: v.id, spec: v.spec })) };
  }
};
const demo = { local: false, sign: "", list: sample.list, detail: sample.find };
function selectSource(query) {
  if (query?.local !== "1") return demo;
  const platform = wx.getDeviceInfo ? wx.getDeviceInfo().platform : wx.getSystemInfoSync().platform;
  if (platform !== "devtools") return demo;
  return query.wishes === "1" ? { ...local, submitWish } : local;
}

// Separate, explicitly enabled developer workstation receiver. Never use
// the read-only phone preview host for a customer submission.
function submitWish(data) {
  return new Promise((resolve, reject) => wx.request({
    url: "http://127.0.0.1:11697/api/wishes", method: "POST", data, timeout: 55000,
    header: { "content-type": "application/json", "X-Petstar-Wish": "mini" },
    success: r => r.statusCode === 200 || r.statusCode === 202 ? resolve(r.data) : reject(Error()),
    fail: reject
  }));
}

// The simulator's image renderer cannot read the loopback server's same-origin
// resources directly. Keep the server policy intact and use WeChat session files.
const photos = new Map();
function photo(url) {
  if (!url || !url.startsWith(origin + "/")) return Promise.resolve("");
  const path = url.slice(origin.length);
  if (storeMode && !/\?v=[a-f0-9]{16}$/.test(path)) return Promise.resolve("");
  if (url !== sign && !/^\/media\/(?:thumb\/p-\d{39}|gallery\/p-\d{39}\/\d+)$/.test(storeMode ? path.slice(0,-19) : path))
    return Promise.resolve("");
  if (photos.has(url)) return photos.get(url);
  const pending = new Promise((resolve, reject) => {
    wx.downloadFile({
      url, timeout: 8000, fail: reject,
      success: r => resolve(r.statusCode === 200 ? r.tempFilePath : "")
    });
  }).catch(() => "").then(path => {
    if (!path && photos.get(url) === pending) photos.delete(url);
    return path || "";
  });
  if (photos.size >= 64) photos.delete(photos.keys().next().value);
  photos.set(url, pending);
  return pending;
}

function thumbnails(page, field, rows, offset = 0) {
  rows.forEach(({ id, thumb }, i) => {
    if (!thumb) return;
    const index = offset + i;
    photo(thumb).then(path => {
      if (path && page.data[field]?.[index]?.id === id)
        page.setData({ [field + "[" + index + "].photo"]: path });
    });
  });
}
module.exports = { selectSource, idPattern, photo, thumbnails, demo };
