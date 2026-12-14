import { createHash } from "node:crypto";
import { makeIndex, compact } from "./shop_index.mjs";

export const sha = value => createHash("sha256").update(value).digest("hex");
export const digest = value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
const id = value => typeof value === "string" && /^p-\d{39}$/.test(value);
const text = value => typeof value === "string" && value.length <= 512 &&
  !/[\x00-\x1f]|https?:\/\/|[a-z]:[\\/]/i.test(value);
const money = value => value === null || Number.isFinite(value) && value > 0 &&
  value <= 99999 && Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;
const exact = (entry, fields) => entry && Object.keys(entry).sort().join(" ") === fields;

export function checkImage(bytes, key, limit) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 20 || bytes.length > limit ||
      bytes.toString("latin1", 0, 4) !== "RIFF" || bytes.toString("latin1", 8, 12) !== "WEBP" ||
      bytes.readUInt32LE(4) !== bytes.length - 8 || sha(bytes) !== key) throw Error("展示图校验失败");
}

// Never trust a file name, route or extra field from a manifest.
export function checkManifest(doc) {
  return validate(doc, 1);
}

export function checkAuditManifest(doc) {
  return validate(doc, "private-audit");
}

function validate(doc, version) {
  if (!exact(doc, "date rows tree version") || doc.version !== version ||
      !/^\d{4}-\d\d-\d\d$/.test(doc.date) || new Date(doc.date).toISOString().slice(0, 10) !== doc.date ||
      !Array.isArray(doc.rows) || !doc.rows.length || doc.rows.length > 10000 ||
      !Array.isArray(doc.tree) || !doc.tree.length || Buffer.byteLength(JSON.stringify(doc)) > 8 * 1024 * 1024)
    throw Error("商品清单无效");
  const paths = new Set(), groups = new Map(), ids = new Set(), images = new Map();
  const names = new Set();
  for (const branch of doc.tree) {
    if (!Array.isArray(branch) || branch.length !== 2 || !text(branch[0]) || !branch[0] ||
        names.has(branch[0]) || !Array.isArray(branch[1])) throw Error("店内分类无效");
    const [parent, children] = branch;
    names.add(parent);
    if (!children.length) paths.add(parent);
    for (const child of children) {
      if (!text(child) || !child || paths.has(parent + ">" + child)) throw Error("二级分类无效");
      paths.add(parent + ">" + child);
    }
  }
  for (const r of doc.rows) {
    const tier = r && Object.hasOwn(r, "minimum");
    const box = r && Object.hasOwn(r, "stripsPerBox");
    if (!exact(r, "brand category code discountPrice gallery group id " + (tier ? "minimum " : "") +
        "name originalPrice paths quantity rank shelf single spec " + (box ? "stripsPerBox " : "") + "thumb") ||
        (box && (!tier || r.stripsPerBox !== 5 || r.minimum !== r.stripsPerBox ||
          r.originalPrice !== null || !r.discountPrice)) ||
        !id(r.id) || ids.has(r.id) || ![r.name, r.spec, r.brand, r.category].every(text) || !r.name ||
        !(r.code === null || text(r.code)) || !(r.shelf === null || [1,2,3,4,5,6].includes(r.shelf)) ||
        !Array.isArray(r.paths) || !r.paths.length || !r.paths.every(p => paths.has(p)) ||
        !r.paths.some(p => p.split(">")[0] === r.category) ||
        !Number.isSafeInteger(r.rank) || r.rank < 0 || !Number.isSafeInteger(r.quantity) || r.quantity < 0 ||
        !money(r.originalPrice) || !money(r.discountPrice) ||
        !(!tier && r.single === true && (r.originalPrice || r.discountPrice) ||
          tier && r.single === false && r.group === null && (r.originalPrice || box) &&
          Number.isSafeInteger(r.minimum) && r.minimum >= 2 && r.minimum <= 9999 ||
          !tier && version === "private-audit" && r.single === false && r.group === null &&
          r.originalPrice === null && r.discountPrice === null) ||
        (r.discountPrice && r.originalPrice && r.discountPrice >= r.originalPrice) ||
        !digest(r.thumb) || !Array.isArray(r.gallery) || !r.gallery.length || r.gallery.length > 10 ||
        !r.gallery.every(digest)) throw Error("商品字段、价格或图集不完整");
    ids.add(r.id);
    images.set(r.thumb, 256 * 1024);
    for (const key of r.gallery) if (!images.has(key)) images.set(key, 1024 * 1024);
    if (r.group !== null) {
      if (!id(r.group)) throw Error("归组键无效");
      if (!groups.has(r.group)) groups.set(r.group, []);
      groups.get(r.group).push(r);
    }
  }
  for (const [key, rows] of groups) {
    const labels = new Set(rows.map(row => compact(row.spec)));
    if (rows[0].id !== key || rows.some(row => row.name !== rows[0].name) ||
        rows.length !== labels.size || (rows.length > 1 && labels.has(""))) throw Error("规格归属不明确");
  }
  return images;
}

// Only use prevalidated content digests. Never expose the manifest as a public route.
export function cloudCatalog(doc, readImage) {
  return materialize(doc, readImage, checkManifest(doc));
}

export function auditCatalog(doc, readImage) {
  return materialize(doc, readImage, checkAuditManifest(doc));
}

function materialize(doc, readImage, images) {
  const byId = new Map(doc.rows.map(r => [r.id, r]));
  const entries = doc.rows.map(r => {
    const { id, name, spec, code, category, shelf, quantity, originalPrice, discountPrice } = r;
    const item = { id, name, spec, code, category, shelf, inStock: quantity > 0,
      originalPrice, discountPrice, thumb: "/media/thumb/" + id };
    if (r.minimum) {
      item.minimum = r.minimum;
      if (r.stripsPerBox) item.stripsPerBox = r.stripsPerBox;
      if (quantity > 0 && quantity < r.minimum) item.shortStock = true;
    }
    return { item, quantity, single: r.single, sales: r.rank,
      product: { ...item, brand: r.brand, groupId: r.group, paths: r.paths, gallery: r.gallery } };
  });
  const { list, detail } = makeIndex(doc.date, entries, doc.tree);
  return { date: doc.date, list, detail, async media(kind, id, n) {
    const row = byId.get(id);
    const key = kind === "thumb" ? row?.thumb : kind === "gallery" && Number.isSafeInteger(n) ? row?.gallery[n] : null;
    if (!key) return null;
    const bytes = await readImage(key);
    checkImage(bytes, key, images.get(key));
    return bytes;
  } };
}
