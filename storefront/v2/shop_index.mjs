// Same search, grouping and prices in the local and portable stores. No source files.
import { createHash } from "node:crypto";

const pageSize = 5;
const categoryOrder = ["猫粮", "狗粮", "猫零食", "狗零食", "零食", "猫砂", "营养", "用品", "其他"];
const shortcuts = new Map([["猫粮", "猫咪主粮"], ["狗粮", "狗狗主粮"], ["猫零食", "猫咪零食"],
  ["狗零食", "狗狗零食"], ["猫砂", "猫砂猫砂盆用品"], ["营养", "营养保健"], ["玩具", "猫咪玩具"]]);
export const webpPrefix = "data:image/webp;base64,";
export const normalize = value => String(value ?? "").normalize("NFKC").trim().toLowerCase()
  .replace(/(\d)\s*(?:公斤|千克|kg)(?![a-z])/gu, "$1kg")
  .replace(/(\d)\s*(?:克|g)(?![a-z])/gu, "$1g");
export const compact = value => normalize(value).replace(/\s+/gu, "");

export function makeIndex(date, retained, tree) {
  const groups = new Map();
  for (const entry of retained) {
    const id = entry.product.groupId;
    if (!id) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(entry);
  }
  const rowsById = new Map();
  const listGroups = new Map();
  const unknownPrices = [];
  const unpricedKeys = [];
  const regularPrices = [];
  for (const entry of retained) {
    const { item, product, quantity, reason } = entry;
    if (item.stripsPerBox) {
      const cents = Math.round(item.discountPrice * 100) * item.stripsPerBox;
      item.boxLabel = item.minimum + " 条起购 · 1 盒 ¥" + (cents / 100).toFixed(2);
    }
    const variants = entry.single ? (groups.get(product.groupId) ?? [entry])
      .filter(row => row.single).map(row => ({ id: row.item.id, spec: row.item.spec })) : [];
    if (variants.length > 1) item.variantCount = variants.length;
    if (rowsById.has(item.id)) throw new Error("商品标识冲突。");
    rowsById.set(item.id, { entry, quantity, variants });
    if (entry.single && entry.noPromotion && item.originalPrice != null) {
      regularPrices.push({ code: item.code, name: item.name, spec: item.spec, price: item.originalPrice });
    }
    if (item.originalPrice === null && item.discountPrice === null) {
      unknownPrices.push({ name: item.name, spec: item.spec, code: item.code, reason });
      unpricedKeys.push(JSON.stringify([item.id, reason]));
    }
    // Only proven single-unit siblings share a listing; never infer membership by name or code.
    const key = entry.single && product.groupId ? product.groupId : item.id;
    if (!listGroups.has(key)) listGroups.set(key, []);
    listGroups.get(key).push(entry);
  }
  const presentPaths = new Set(retained.flatMap(({product}) => product.paths ?? [product.category]));
  const parents = new Set([...presentPaths].map(path => path.split(">")[0]));
  const categories = (tree ? tree.map(([name]) => name) : categoryOrder).filter(name => parents.has(name));
  const children = new Map(tree?.map(([key, subs]) => [key, subs.filter(s => presentPaths.has(key + ">" + s))]));
  return {
    date,
    deliveryRows() {
      const ranks = [...new Set(retained.map(row => row.sales).filter(n => n > 0))].sort((a, b) => a - b);
      return { tree, rows: retained.map(({ item, product, quantity, sales, single }) => ({
        id: item.id, name: item.name, spec: item.spec, code: item.code, shelf: item.shelf ?? null,
        category: item.category, brand: product.brand ?? "", paths: product.paths,
        originalPrice: item.originalPrice, discountPrice: item.discountPrice,
        quantity, rank: ranks.indexOf(sales) + 1, single,
        ...(item.minimum ? { minimum:item.minimum } : {}),
        ...(item.stripsPerBox ? { stripsPerBox:item.stripsPerBox } : {}),
        group: single && groups.get(product.groupId)?.[0].item.id || null
      })) };
    },
    localSample() {
      const ranks = [...new Set(retained.map(row => row.sales).filter(n => n > 0))].sort((a,b) => a-b);
      const rows = retained.map(({ item, product, quantity, single, sales }) => ({
        item, quantity, single, rank: ranks.indexOf(sales) + 1, brand: product.brand,
        group: single && groups.get(product.groupId)?.[0].item.id || null,
        photo: product.photo, gallery: product.gallery,
      }));
      return JSON.stringify({ date, rows });
    },
    unknownPrices, regularPrices,
    unpricedDigest: createHash("sha256").update(JSON.stringify(unpricedKeys.sort())).digest("hex"),
    list({ q, category, subcategory, offset, inStock, mode } = {}) {
      const requestedCategory = tree && shortcuts.get(category) || category;
      const wanted = categories.find(c => normalize(c) === normalize(requestedCategory)) ?? normalize(requestedCategory);
      const child = typeof subcategory === "string" ? subcategory.trim() : "";
      const query = normalize(q).replace(/([1-6])\s*号\s*(?:货\s*)?架|货\s*架\s*([1-6])/gu,
        (_, left, right) => `${left ?? right}号架`);
      const qCompact = compact(query);
      const terms = /^(?:kw)?[0-9]{4}$/u.test(qCompact) ? [qCompact] : query.split(/\s+/u).filter(Boolean);
      const browsing = !terms.length && mode === "browse" && !child;
      const hits = [];
      const unpriced = [];
      const later = [];
      for (const members of listGroups.values()) {
        const matches = members.filter(({ product }) =>
          (inStock !== true || product.inStock === true)
          && (!child || product.paths?.includes(wanted + ">" + child))
          && (browsing || !wanted || wanted === "全部" || categoryMatches(product, wanted))
          && terms.every(term => searchMatches(product, term)));
        const selected = matches.find(({ item }) => item.inStock === true) ?? matches[0];
        if (!selected) continue;
        // When jumping to a department, bring in all its secondary memberships exactly once.
        const item = browsing && tree && categoryMatches(selected.product, wanted)
          ? { ...selected.item, category: wanted } : selected.item;
        if (mode === "hot") {
          if (item.inStock && !item.shortStock && item.thumb && (item.discountPrice || item.originalPrice) && selected.sales > 0) hits.push(item);
        } else if (terms.length > 0) hits.push(item);
        else if (item.inStock !== true) later.push(item);
        else if (item.originalPrice === null && item.discountPrice === null) unpriced.push(item);
        else hits.push(item);
      }
      hits.push(...unpriced, ...later);
      const sales = item => rowsById.get(item.id).entry.sales;
      if (mode === "hot") hits.sort((a, b) => sales(b) - sales(a));
      if (browsing) {
        const rank = item => item.inStock !== true ? 3 : !item.originalPrice && !item.discountPrice ? 2 : item.thumb ? 0 : 1;
        hits.sort((a, b) => categories.indexOf(a.category) - categories.indexOf(b.category)
          || rank(a) - rank(b) || sales(b) - sales(a));
      }
      const requested = typeof offset === "string" && /^[0-9]+$/u.test(offset) ? Number(offset) : offset;
      let start = Number.isSafeInteger(requested) && requested > 0 ? requested : 0;
      if (browsing && !start && wanted && categories.includes(wanted)) {
        start = Math.max(0, hits.findIndex(item => item.category === wanted));
      }
      const items = hits.slice(start, start + pageSize).map(item => ({ ...item }));
      const sections = new Set(items.map(p => p.category));
      if (child) sections.add(wanted);
      return { items, total: hits.length, nextOffset: start + pageSize < hits.length ? start + pageSize : null,
        ...(tree && mode === "browse" ? {
          selected: categories.includes(wanted) ? wanted : "",
          children: Object.fromEntries([...sections].map(name => [name, children.get(name) ?? []])),
        } : {}),
        categories: [...categories] };
    },
    detail(id) {
      const row = rowsById.get(id);
      if (!row) return null;
      return { ...row.entry.item, quantity: row.quantity,
        gallery: (row.entry.product.gallery ?? []).map((_, index) => `/media/gallery/${id}/${index}`),
        variants: row.variants.map(variant => ({ ...variant })) };
    },
    media(kind, id, index) {
      const product = rowsById.get(id)?.entry.product;
      const image = kind === "thumb" ? product?.photo
        : kind === "gallery" && Number.isSafeInteger(index) && index >= 0 ? product?.gallery?.[index] : null;
      return image ? Buffer.from(image.slice(webpPrefix.length), "base64") : null;
    },
  };
}

function categoryMatches(product, category) {
  if (product.paths) return product.paths.some(path => path.split(">")[0] === (shortcuts.get(category) ?? category)
    || category === "零食" && path.split(">")[0].endsWith("零食"));
  return product.category === category || category === "零食" && product.category.endsWith("零食");
}

function searchMatches(product, term) {
  if (/^(?:kw)?[0-9]{4}$/u.test(term)) return product.code === term.replace(/^kw/u, "");
  if (/^[1-6]号架$/u.test(term)) return product.shelf === Number(term[0]);
  return categoryMatches(product, term) || [product.category, product.name, product.spec, product.brand, product.code,
    ...(product.paths ?? [])]
    .some(value => compact(value).includes(term));
}
