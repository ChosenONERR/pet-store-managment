import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { makeIndex, compact, normalize, webpPrefix } from "./shop_index.mjs";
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
// Public keys must survive ordering changes, including a reused shelf code.
export function productKey(sku) {
  const hash = createHash("sha256").update("petstar:v2:" + sku).digest("hex");
  return "p-" + BigInt("0x" + hash.slice(0, 32)).toString().padStart(39, "0");
}
const skuPattern = /^[0-9]{6,24}$/u;
const identity = ["name", "spec", "code", "brand", "category", "inStock"];
const isMoney = value => Number.isFinite(value) && value > 0 && value <= 99999
  && Math.abs(value - Math.round(value * 100) / 100) < 1e-8;
const minText = /(?:[2-9][0-9]*|1[0-9]+|[二三四五六七八九十百千两]+)\s*[个片袋罐件支条包盒瓶套根张组]?(?:\s*起[购买拍订售]|\s*及以上)/u;

// Only a fresh export can prove the price for a minimum purchase. Do not upgrade old receipts.
function minimumOffer(row, quantity, parent) {
  const n = row?.minimum;
  if (!Number.isSafeInteger(n) || n < 2 || n > 9999 || quantity === null ||
      !Object.hasOwn(row, "tierDiscount")) return null;
  // Owner confirmed this exact five-strip SKU, not its shelf code or its ten-strip sibling.
  const signature = createHash("sha256").update(JSON.stringify([
    row.skuId, parent, row.name, row.spec, row.code, n
  ])).digest("hex");
  if (signature === "ee9de998a788366ab05448a3e727902a7f09b89b79f005d42f07c35a1b07aa29") {
    // The export's base price has no verified per-strip unit. Never compare or fall back to it.
    if (row.noPromotion !== false || !isMoney(row.tierDiscount))
      return { reason: "每条活动价缺失或无效，请核实每条售价，不按整盒原价计价" };
    return { minimum:n, stripsPerBox:n, originalPrice:null, discountPrice:row.tierDiscount };
  }
  const label = normalize(row.spec);
  const claims = [...normalize(row.name + " " + row.spec).matchAll(/(\d+)\s*([个片袋罐件支条包盒瓶套根张组]?)\s*起[购买拍订售]/gu)];
  const pack = label.match(/(\d+)\s*([片袋罐支条包瓶根张])\s*\/\s*[盒包袋箱套]/u);
  if (claims.some(m => Number(m[1]) !== n || (pack && m[2] === pack[2] && Number(pack[1]) > 1)) ||
      /[二三四五六七八九十百千两]+[个片袋罐件支条包盒瓶套根张组]?\s*起[购买拍订售]/u.test(label))
    return { reason: "起购数或计价单位与规格冲突，请确认每件对应的包装和起购数量" };
  const sale = row.tierDiscount;
  if (!isMoney(row.originalPrice) || !(row.noPromotion === true && sale === null ||
      row.noPromotion === false && isMoney(sale) && sale < row.originalPrice)) return null;
  return { minimum:n, originalPrice:row.originalPrice, discountPrice:sale };
}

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
    const quantity = matched && Number.isSafeInteger(matched.quantity) && matched.quantity >= 0
      && (matched.quantity > 0) === product.inStock ? matched.quantity : null;
    const offer = skuParents && tier ? minimumOffer(matched, quantity, skuParents[original.id]) : null;
    const originalPrice = single && isMoney(price) ? price : offer?.originalPrice ?? null;
    const verifiedDiscount = matched?.shopDiscount ?? matched?.verifiedSingleDiscount;
    const discountPrice = single && matched?.minimum === 1 && isMoney(verifiedDiscount)
      && (originalPrice === null || verifiedDiscount < originalPrice) ? verifiedDiscount : offer?.discountPrice ?? null;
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
    if (offer?.minimum) {
      item.minimum = offer.minimum;
      if (offer.stripsPerBox) item.stripsPerBox = offer.stripsPerBox;
      if (quantity > 0 && quantity < offer.minimum) item.shortStock = true;
    }
    const reason = offer?.reason ?? (tier ? "该规格为多件起购，单买价格待核"
      : sourceRows != null && !matched ? "库存导出未匹配到同一规格"
        : !single ? "未核实一件起购"
          : "未核实单件原价");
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
