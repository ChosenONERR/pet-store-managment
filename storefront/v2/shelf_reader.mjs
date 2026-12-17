// Private WeChat event function. The caller never supplies an object path or an identity.
import { cloudCatalog, digest, sha } from "./cloud_catalog.mjs";

export function reader({ appId, readers, root, revision, read, sign, levels = false, updatedAt }) {
  let cached;
  async function load() {
    const bytes = await read(root + "/catalog/" + revision + ".json");
    if (!Buffer.isBuffer(bytes) || sha(bytes) !== revision) throw Error("版本校验失败");
    const doc = JSON.parse(bytes.toString("utf8"));
    const catalog = cloudCatalog(doc);
    return { catalog, rows: new Map(doc.rows.map(r => [r.id, r])) };
  }

  return async (event, context) => {
    if (!/^wx[a-f0-9]{16}$/.test(appId) || appId !== context?.APPID ||
        !context.OPENID || !readers.has(context.OPENID)) throw Error("未开放");
    if (!digest(revision) || !/^cloud:\/\/[a-zA-Z0-9.-]+\/shelf$/.test(root))
      throw Error("未配置展示版本");
    const { action, id, q = "", category = "", offset = 0, mode = "" } = event || {};
    const list = action === "list";
    const quote = action === "quote" && levels;
    const ids = event?.ids;
    if (quote ? !Array.isArray(ids) || !ids.length || ids.length > 100 || new Set(ids).size !== ids.length ||
        ids.some(key => typeof key !== "string" || !/^p-\d{39}$/.test(key)) : list ? typeof q !== "string" || q.length > 100 || typeof category !== "string" ||
        category.length > 512 || !Number.isSafeInteger(offset) || offset < 0 || offset > 10000 ||
        !["", "hot"].includes(mode) : action !== "detail" || typeof id !== "string" || !/^p-\d{39}$/.test(id))
      throw Error("不支持的查询");
    if (!cached) cached = load().catch(err => { cached = null; throw err; });
    const { catalog, rows } = await cached;
    const page = list ? catalog.list({ q, category, offset, mode }) : null;
    const detail = list || quote ? null : catalog.detail(id);
    const items = list ? page.items : detail ? [detail] : [];
    const header = { batch: catalog.date, revision, updatedAt };
    function preview(item) {
      const { id, name, category, spec, shelf, originalPrice, discountPrice, inStock,
        variantCount = 1, minimum, shortStock, stripsPerBox, boxLabel } = item;
      const n = rows.get(id).quantity;
      return { id, name, category, spec, shelf, originalPrice, discountPrice, inStock,
        code: /^(?:kw)?\d{4}$/i.test(item.code) ? item.code : null,
        variantCount, minimum, shortStock, stripsPerBox, boxLabel,
        ...(levels ? { quantity:n } : {}) };
    }
    // One immutable catalogue per quote. No gallery reads or image signing on quantity changes.
    const files = new Set();
    if (quote && event.photos === true) for (const key of ids) if (rows.has(key)) files.add(rows.get(key).thumb);
    for (const item of items) {
      const row = rows.get(item.id);
      files.add(row.thumb);
      if (levels && list) for (const v of catalog.detail(item.id).variants) files.add(rows.get(v.id).thumb);
      if (!list) row.gallery.forEach(key => files.add(key));
    }
    const path = key => root + "/images/" + key + ".webp";
    const links = files.size ? await sign([...files].map(path)) : [];
    const urls = new Map(links.map(file => [file.fileID, file.tempFileURL]));
    function image(key) {
      const url = urls.get(path(key));
      return typeof url === "string" && url.startsWith("https://") ? url : "";
    }
    if (quote) return { ...header, items:ids.map(key => {
      const item = catalog.detail(key);
      return item ? { ...preview(item), thumb:image(rows.get(key).thumb) } : null;
    }) };
    const display = items.map(item => {
      const row = rows.get(item.id);
      const variants = levels ? catalog.detail(item.id).variants.map(v => ({ ...preview(catalog.detail(v.id)), thumb:image(rows.get(v.id).thumb) })) : detail?.variants;
      return { ...preview(item), thumb:image(row.thumb),
        ...(variants ? {variants} : {}),
        ...(!list ? { gallery: row.gallery.map(image).filter(Boolean) } : {}) };
    });
    return list ? { ...header, items: display, categories: page.categories, nextOffset: page.nextOffset }
      : { ...header, item: display[0] || null };
  };
}
