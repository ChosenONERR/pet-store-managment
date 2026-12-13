import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { isLocalWebP, projectReviewedCatalog, projectCatalog } from "../public_release_rehearsal.mjs";

const seed = new URL("../../outputs/customer_storefront_preview/", import.meta.url);
const candidate = new URL("catalog_candidate_20261211-olnmu2iw/", seed);
const defaults = {
  basePath: new URL("storefront_snapshot_candidate.json", candidate),
  reviewPath: new URL("storefront_snapshot_review_pilot.json", candidate),
  sourcePath: new URL("catalog_scope_probe_20261211_094958/2026-12-11 美团导出商品库存情况.xlsx", seed),
};
// The existing candidate has no source digest field. Pin the audited local pair, not just a date or filename.
const sourceBindings = new Map([
  ["481aa4acee65bd0f68eaa7a5a32555a7f7f3a26fb0f07e5cc41263ae0faf47ad",
    "de26a6b5a60eb93bbe37fa8465e49c0faf58ee589c16da4594fdbe403c68753a"],
  ["87cd37ba1cb3dcd393cdeb6671a0dc2ac82f0eda92210d0a8cd5ebf9c86df9d6",
    "7593f0a554aa215e5cd738799f888f038e3f90aaae6ee89eca95ed95a10ea42b"],
]);
const run = promisify(execFile);
const pageSize = 5;
// Public keys must survive ordering changes, including a reused shelf code.
export function productKey(sku) {
  const hash = createHash("sha256").update("petstar:v2:" + sku).digest("hex");
  return "p-" + BigInt("0x" + hash.slice(0, 32)).toString().padStart(39, "0");
}
const categoryOrder = ["猫粮", "狗粮", "猫零食", "狗零食", "零食", "猫砂", "营养", "用品", "其他"];
const shortcuts = new Map([["猫粮", "猫咪主粮"], ["狗粮", "狗狗主粮"], ["猫零食", "猫咪零食"],
  ["狗零食", "狗狗零食"], ["猫砂", "猫砂猫砂盆用品"], ["营养", "营养保健"], ["玩具", "猫咪玩具"]]);
const webpPrefix = "data:image/webp;base64,";
const skuPattern = /^[0-9]{6,24}$/u;
const identity = ["name", "spec", "code", "brand", "category", "inStock"];
const normalize = value => String(value ?? "").normalize("NFKC").trim().toLowerCase()
  .replace(/(\d)\s*(?:公斤|千克|kg)(?![a-z])/gu, "$1kg")
  .replace(/(\d)\s*(?:克|g)(?![a-z])/gu, "$1g");
const compact = value => normalize(value).replace(/\s+/gu, "");
const isMoney = value => Number.isFinite(value) && value > 0 && value <= 99999
  && Math.abs(value - Math.round(value * 100) / 100) < 1e-8;
const minText = /(?:[2-9][0-9]*|1[0-9]+|[二三四五六七八九十百千两]+)\s*[个片袋罐件支条包盒瓶套根张组]?(?:\s*起[购买拍订售]|\s*及以上)/u;

export async function loadShop({ previous = false } = {}) {
  const directory = new URL("shop_cart_20261212/", seed);
  const approved = new URL("shop_approved_20261212/reviewed.json", seed);
  return loadCatalog({
    basePath: new URL("category_base.json", directory),
    reviewPath: previous ? new URL("category_review_all.json", directory) : approved,
    sourcePath: new URL("2026-12-12_124338_店内分类.xlsx", directory),
  });
}

// A separate in-memory candidate, never a replacement for the running preview.
export async function readSyncPayload(args, python = process.env.PETSTAR_STOREFRONT_PYTHON || "python") {
  const script = fileURLToPath(new URL("sync_catalog.py", import.meta.url));
  try {
    const { stdout } = await run(python, ["-B", "-X", "utf8", script, ...args], {
      encoding: "utf8", maxBuffer: 4 * 1024 * 1024, timeout: 90000, windowsHide: true,
    });
    return JSON.parse(stdout);
  } catch {
    throw new Error("商品同步校验失败，请检查全店下载凭证、批次日期、原表完整性和本机依赖。未切换版本。");
  }
}

export async function loadSyncCandidate(args, python) {
  // Only the historical replay compares against the pre-supplement 785-image view.
  let payload = await readSyncPayload(args, python);
  if (payload.chain.length) {
    const { withSavedImages } = await import("./sync_versions.mjs");
    payload = await withSavedImages(payload);
  }
  return projectSyncPayload(payload, { fullGallery: Boolean(payload.chain.length || payload.imageUpdates) });
}

export async function readDisplay(update, files = { lstat, readFile }) {
  const { batch, thumb, images } = update;
  if (typeof batch !== "string" || !/^gallery_fetch-[a-z0-9_]{8}$/u.test(batch)
      || !Array.isArray(images) || !images.length || images.length > 10)
    throw new Error("无效的图集批次或数量。");
  const directory = new URL(batch + "/", seed);
  if (!(await files.lstat(directory)).isDirectory()) throw new Error("图集目录异常。");
  async function asset(hash, limit) {
    if (typeof hash !== "string" || !/^[a-f0-9]{64}$/u.test(hash)) throw new Error("图片指纹格式异常。");
    const file = new URL(hash + ".webp", directory);
    const info = await files.lstat(file);
    if (!info.isFile() || info.size > limit) throw new Error("展示图文件异常。");
    const raw = await files.readFile(file);
    const uri = webpPrefix + raw.toString("base64");
    if (createHash("sha256").update(raw).digest("hex") !== hash || !isLocalWebP(uri, limit))
      throw new Error("展示图回读不符。");
    return uri;
  }
  const photo = await asset(thumb, 256 * 1024);
  const gallery = await Promise.all(images.map(key => asset(key, 1024 * 1024)));
  return { photo, gallery };
}

export async function projectSyncPayload(payload, { fullGallery = false } = {}) {
  const { snapshot, sourceRows, tree, reports, reuse } = payload;
  const baseBytes = await readFile(new URL("shop_cart_20261212/category_base.json", seed));
  const [folder, expected] = fullGallery
    ? ["gallery_delta-1ei237th", "d048ec50cced2383e73e381a4a8bb3e305395a1c2788c017be13b40610b89bc4"]
    : ["shop_approved_20261212", "6fd5f1b7d05b7d22f818b43f31b66f35b347c43a3c30f8fd6c48b2c69f32a5ef"];
  const view = await readFile(new URL(folder + "/reviewed.json", seed));
  if (createHash("sha256").update(view).digest("hex") !== expected)
    throw new Error("初始图集版本有变，停止同步。");
  const previous = projectReviewedCatalog(baseBytes, JSON.parse(view));
  const base = JSON.parse(baseBytes).products.filter(p => !p.singleAlternativeId || p.groupId);
  const permitted = new Set(reuse);
  const photos = new Map();
  const updates = new Map(Object.entries(payload.imageUpdates ?? {}));
  base.forEach(({ id }, index) => {
    const { photo, gallery } = previous.products[index];
    if (photo && (permitted.has(id) || updates.get(id) === "base")) photos.set(id, { photo, gallery });
  });
  for (const [id, update] of updates) {
    if (update === null) photos.delete(id);
    else if (update === "base") {
      if (!photos.has(id)) throw new Error("基准图集不存在。");
    } else photos.set(id, await readDisplay(update));
  }
  const projection = projectCatalog(snapshot);
  snapshot.products.filter(p => !p.singleAlternativeId || p.groupId).forEach(({ id }, index) => {
    if (photos.has(id)) Object.assign(projection.products[index], photos.get(id));
  });
  const catalog = assemble(snapshot, projection, sourceRows, tree, payload.skuParents);
  const last = reports.at(-1);
  if (last?.galleries) {
    const pictured = snapshot.products.filter(p => photos.has(p.id)).length;
    const current = { ...last, galleries: { ...last.galleries, pictured } };
    return { catalog, reports: [...reports.slice(0, -1), current] };
  }
  return { catalog, reports };
}

export async function loadCatalog({
  basePath = defaults.basePath, reviewPath = defaults.reviewPath, sourcePath = defaults.sourcePath,
  pythonExecutable = process.env.PETSTAR_STOREFRONT_PYTHON || "python",
} = {}) {
  const baseBytes = await readFile(basePath);
  const snapshot = JSON.parse(baseBytes.toString("utf8"));
  const expected = sourceBindings.get(createHash("sha256").update(baseBytes).digest("hex"));
  if (sourcePath !== null && !expected) throw new Error("基础快照没有经过核对的库存导出绑定。");
  const projection = reviewPath === null ? projectCatalog(snapshot) :
    projectReviewedCatalog(baseBytes, JSON.parse(await readFile(reviewPath, "utf8")));
  const sourceRows = sourcePath === null ? undefined : await readSource(sourcePath, expected, pythonExecutable);
  if (!sourceRows?.some(row => row.paths)) return assemble(snapshot, projection, sourceRows);
  const tree = await readFile(new URL("shop_cart_20261212/category_tree.json", seed));
  if (createHash("sha256").update(tree).digest("hex") !== "ea9c467cc44f10341852375e6ab099be8f17af37a3e32601cabd21ad58940580")
    throw new Error("店内分类顺序与验收记录不一致。");
  return assemble(snapshot, projection, sourceRows, JSON.parse(tree));
}

async function readSource(path, expected, pythonExecutable) {
  const source = path instanceof URL ? fileURLToPath(path) : resolve(path);
  const script = fileURLToPath(new URL("read_source.py", import.meta.url));
  try {
    const { stdout } = await run(pythonExecutable, ["-B", "-X", "utf8", script, source, expected], {
      encoding: "utf8", maxBuffer: 4 * 1024 * 1024, timeout: 30_000, windowsHide: true,
    });
    const rows = JSON.parse(stdout);
    if (!Array.isArray(rows) || !rows.length) throw new Error();
    return rows;
  } catch (error) {
    if (error.code === 2) throw new Error("库存导出 SHA-256 与已核对的基础快照绑定不符。");
    throw new Error("无法读取本地库存导出；请检查文件和带 openpyxl 的 Python（pythonExecutable）。");
  }
}

// Pure entry point. Optional sourceRows must already be verified by the caller; loadCatalog verifies the seed on disk.
// Only loadCatalog can attach images, via the verified reviewed projection.
export function createCatalog({ snapshot, sourceRows, tree, skuParents } = {}) {
  return assemble(snapshot, projectCatalog(snapshot), sourceRows, tree, skuParents);
}

function assemble(snapshot, projection, sourceRows, tree, skuParents) {
  const sources = new Map();
  for (const row of sourceRows ?? []) {
    if (typeof row?.skuId !== "string" || !skuPattern.test(row.skuId) || sources.has(row.skuId)) {
      throw new Error("库存导出含无效或重复的规格标识。");
    }
    sources.set(row.skuId, row);
  }
  const base = snapshot.products.filter(item => !item.singleAlternativeId || item.groupId);
  if (skuParents !== undefined) {
    if (!skuParents || typeof skuParents !== "object" || Array.isArray(skuParents)
        || snapshot.products.length !== sources.size || snapshot.products.some(({ id, singleAlternativeId }) =>
          !sources.has(id) || typeof skuParents[id] !== "string" || !/^[a-f0-9]{64}$/u.test(skuParents[id])
          || (singleAlternativeId && (skuParents[id] !== skuParents[singleAlternativeId]
            || !(sources.get(id).minimum > 1) || sources.get(singleAlternativeId)?.minimum !== 1))))
      throw new Error("同批商品归属缺失或与起购档冲突。");
  }
  const internalIds = new Set(snapshot.products.map(item => item.id));
  const publicIds = new Set();
  if (projection.date !== snapshot.date || projection.products.length !== base.length) {
    throw new Error("对客投影与基础规格不一致。");
  }
  const singleGroups = new Set();
  const families = new Map();
  const entries = projection.products.map((product, index) => {
    const original = base[index];
    if (!/^p-[0-9]{6,}$/u.test(product.id) || publicIds.has(product.id) || internalIds.has(product.id)
        || identity.some(key => product[key] !== original[key])) throw new Error("对客规格映射不一致。");
    publicIds.add(product.id);
    if ([product.name, product.spec, product.brand].some(value =>
      (value.match(/[0-9]{6,24}/gu) ?? []).some(id => internalIds.has(id)))) {
      throw new Error("对客文本含内部规格标识。");
    }
    const row = sources.get(original.id);
    const matched = row && row.name === product.name && row.spec === product.spec && row.code === product.code
      && (product.minimum == null || row.minimum === product.minimum) ? row : null;
    const tier = product.minimum > 1 || matched?.minimum > 1 || minText.test(normalize(product.spec))
      || minText.test(normalize(product.name));
    const single = !tier && (matched ? matched.minimum === 1
      : product.minimum === 1 || product.priceKind === "regular" || product.priceKind === "snapshot");
    const price = sourceRows == null ? (product.priceKind === "regular" ? product.price : null)
      : matched?.minimum === 1 ? matched.originalPrice : null;
    const originalPrice = single && isMoney(price) ? price : null;
    const verifiedDiscount = matched?.shopDiscount ?? matched?.verifiedSingleDiscount;
    const discountPrice = single && matched?.minimum === 1 && isMoney(verifiedDiscount)
      && (originalPrice === null || verifiedDiscount < originalPrice) ? verifiedDiscount : null;
    const quantity = matched && Number.isSafeInteger(matched.quantity) && matched.quantity >= 0
      && (matched.quantity > 0) === product.inStock ? matched.quantity : null;
    const { name, spec, code, shelf, inStock } = product;
    const paths = tree ? matched?.paths : null;
    if (tree && (!paths?.length || paths.some(path => {
      const [parent, child, ...rest] = path.split(">");
      return rest.length || !tree.some(([key, subs]) => parent === key && (child ? subs.includes(child) : !subs.length));
    }))) throw new Error("未能核对同一规格的店内分类。");
    const main = paths?.find(p => !/^(品牌活动专场>|爆品萌宠福利$)/u.test(p)) ?? paths?.[0];
    const category = main ? main.split(">")[0] : product.category === "猫粮" && /猫条/u.test(name)
      && /零食/u.test(name) && !/主食|全价/u.test(name) ? "猫零食" : product.category;
    const id = productKey(original.id);
    const item = { id, name, spec, code, category, shelf, inStock, originalPrice, discountPrice,
      thumb: product.photo ? `/media/thumb/${id}` : null };
    const reason = tier ? "该规格为多件起购，单买价格待核"
      : sourceRows != null && !matched ? "库存导出未匹配到同一规格"
        : !single ? "未核实一件起购"
          : "未核实单件原价";
    const entry = { product: { ...product, category, paths }, item, quantity, tier, single, reason,
      sales: matched?.monthlySales ?? 0, noPromotion: matched?.noPromotion === true };
    if (skuParents) {
      if (!matched) throw new Error("同批商品归属与规格不符。");
      const parent = skuParents[original.id];
      entry.product.groupId = parent;
      if (!families.has(parent)) families.set(parent, []);
      families.get(parent).push(entry);
    }
    if (single && entry.product.groupId) singleGroups.add(entry.product.groupId);
    return entry;
  });

  const retained = entries.filter(entry => !(entry.tier && singleGroups.has(entry.product.groupId)));
  if (skuParents && retained.filter(entry => entry.single).length !== sourceRows.filter(row => row.minimum === 1).length)
    throw new Error("单买规格覆盖与起购信息不符，保留上一版。");
  const variants = { groups: 0, members: 0, ambiguous: 0 };
  for (const family of families.values()) {
    if (family.some(row => row.item.name !== family[0].item.name))
      throw new Error("同一父商品出现不同标题，停止归组。");
    const singles = family.filter(row => row.single);
    if (singles.length < 2) continue;
    const labels = new Set(singles.map(row => compact(row.item.spec)));
    if (labels.has("") || labels.size !== singles.length) {
      // No way to choose between identical labels. Keep each SKU independently searchable.
      for (const row of singles) row.product.groupId = null;
      variants.ambiguous++;
      continue;
    }
    variants.groups++;
    variants.members += singles.length;
  }
  const catalog = makeIndex(projection.date, retained, tree);
  if (skuParents) catalog.variantSummary = { ...variants, visible: retained.length };
  return catalog;
}

// Only the desktop preview can opt into this fixed, owner-facing trial. Never a source for imports or reports.
export async function loadDesktopSample() {
  const bytes = await readFile(new URL("shop_cart_20261212/shop_preview.json", seed));
  if (createHash("sha256").update(bytes).digest("hex") !== "064db25f7afb2ab6e363e9206348383849240de4d3d77d6d726be4f0aee28e87")
    throw new Error("本机预览样本与验收批次不符。");
  const { date, rows } = JSON.parse(bytes);
  return makeIndex(date, rows.map(({ item, quantity, single, rank, brand, group, photo, gallery }) => ({
    item, quantity, single, sales: rank, product: { ...item, brand, groupId: group, photo, gallery },
  })));
}

function makeIndex(date, retained, tree) {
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
    const variants = entry.single ? (groups.get(product.groupId) ?? [entry])
      .filter(row => row.single).map(row => ({ id: row.item.id, spec: row.item.spec })) : [];
    if (variants.length > 1) item.variantCount = variants.length;
    if (rowsById.has(item.id)) throw new Error("商品标识冲突。");
    rowsById.set(item.id, { entry, quantity, variants });
    if (entry.noPromotion && item.originalPrice != null) {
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
          if (item.inStock && item.thumb && (item.discountPrice || item.originalPrice) && selected.sales > 0) hits.push(item);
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
