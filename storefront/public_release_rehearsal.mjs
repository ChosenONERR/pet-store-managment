import { createHash } from "node:crypto";
import { lstat, mkdtemp, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const categories = new Set(["猫粮", "狗粮", "猫零食", "狗零食", "零食", "猫砂", "用品", "营养", "其他"]);
const priceKinds = new Set(["regular", "snapshot"]);
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const localFile = name => readFile(new URL(name, import.meta.url), "utf8");
const money = value => Number.isFinite(value) && value > 0 && Number.isSafeInteger(Math.round(value * 100))
  && Math.abs(value - Math.round(value * 100) / 100) < 1e-8;
const validDate = value => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(value)
  && !Number.isNaN(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const catalogText = (value, limit) => typeof value === "string" && value.length <= limit;

// The input must come from the trusted local import (including reviewed variant groups).
// Construct each object; neither unknown keys nor extra fields of nested objects pass through.
export function projectCatalog(snapshot) {
  return projectWithImages(snapshot, new Map());
}

function projectWithImages(snapshot, images) {
  if (snapshot?.version !== 1 || !validDate(snapshot.date) || !Array.isArray(snapshot.products)
    || !snapshot.products.length) throw new Error("无效或空的本地商品快照。");
  const ids = new Set();
  const groups = new Map();
  const products = [];
  for (const [index, item] of snapshot.products.entries()) {
    if (!item || typeof item.id !== "string" || !item.id || ids.has(item.id)) {
      throw new Error(`第 ${index + 1} 个规格的内部标识缺失或重复。`);
    }
    ids.add(item.id);
    if (item.singleAlternativeId && !item.groupId) continue;
    if (!catalogText(item.name, 512) || !item.name.trim() || !catalogText(item.spec, 512)
      || !catalogText(item.brand, 128) || !categories.has(item.category)
      || !(item.code === null || typeof item.code === "string" && /^[0-9]{4}$/u.test(item.code))
      || !(item.inStock === null || typeof item.inStock === "boolean")) {
      throw new Error(`第 ${index + 1} 个规格的对客基础字段无效。`);
    }
    const priceConfirmed = money(item.price) && priceKinds.has(item.priceKind)
      && (!item.groupId || item.minimum === 1);
    const product = {
      id: `p-${String(products.length + 1).padStart(6, "0")}`,
      code: item.code, name: item.name, spec: item.spec, brand: item.brand, category: item.category,
      shelf: item.code && /^[1-6]/u.test(item.code) ? Number(item.code[0]) : null,
      inStock: item.inStock, price: priceConfirmed ? item.price : null,
      priceKind: priceConfirmed ? item.priceKind : null,
    };
    if (item.groupId) addVariant(product, item, groups);
    const approved = images.get(item.id);
    if (approved) {
      product.photo = approved.photo;
      product.gallery = approved.gallery;
    }
    products.push(product);
  }
  if (!products.length) throw new Error("没有可演练的对客规格。");
  return { date: snapshot.date, products };
}

function addVariant(product, item, groups) {
  if (typeof item.groupId !== "string" || item.singleAlternativeId) throw new Error("规格归组字段有冲突。");
  if (!groups.has(item.groupId)) groups.set(item.groupId, `g-${groups.size + 1}`);
  product.groupId = groups.get(item.groupId);
  product.minimum = Number.isSafeInteger(item.minimum) && item.minimum > 0 ? item.minimum : null;
  const offer = item.offer;
  if (product.minimum > 1 && offer?.kind === "regular" && typeof offer.unit === "string"
    && /^[个片袋罐件支条包盒瓶]$/u.test(offer.unit)
    && new RegExp(`^${product.minimum}\\s*${offer.unit}\\s*起购`, "u").test(product.spec)
    && money(offer.unitPrice) && money(offer.minimumTotal)
    && Math.round(offer.unitPrice * 100) * product.minimum === Math.round(offer.minimumTotal * 100)) {
    product.offer = { unit: offer.unit, unitPrice: offer.unitPrice, minimumTotal: offer.minimumTotal };
  }
}

function replaceOnce(source, anchor, substitution) {
  if (source.split(anchor).length !== 2) throw new Error("对客模板标记已变更，未生成演练页面。");
  return source.replace(anchor, () => substitution);
}

export async function buildPublicPage(snapshot) {
  return bundlePage(snapshot, projectCatalog(snapshot));
}

const reviewIdentity = ["id", "code", "name", "spec"];
const webpPrefix = "data:image/webp;base64,";
const maxGalleryImages = 10; // Matches catalog_gallery.MAX_GALLERY_IMAGES.

export function isLocalWebP(value, maxBytes) {
  if (typeof value !== "string" || !value.startsWith(webpPrefix)
    || value.length > webpPrefix.length + 4 * Math.ceil(maxBytes / 3)) return false;
  const raw = Buffer.from(value.slice(webpPrefix.length), "base64");
  return raw.length >= 20 && raw.length <= maxBytes && raw.subarray(0, 4).equals(Buffer.from("RIFF"))
    && raw.subarray(8, 12).equals(Buffer.from("WEBP")) && raw.readUInt32LE(4) === raw.length - 8
    && `${webpPrefix}${raw.toString("base64")}` === value;
}

// This is a local-only verification entry. The review snapshot is produced by photo_review.py
// after validating the populated workbook and image-set token against the same clean input.
export async function buildReviewedPreview(baseBytes, ...reviewSnapshots) {
  const data = projectReviewedCatalog(baseBytes, ...reviewSnapshots);
  return bundlePage(JSON.parse(baseBytes.toString("utf8")), data);
}

// V2 streams individual media. It does not need the legacy all-in-one HTML bundle.
export function projectReviewedCatalog(baseBytes, ...reviewSnapshots) {
  const snapshot = JSON.parse(baseBytes.toString("utf8"));
  if (!reviewSnapshots.length) throw new Error("至少提供一份本地审批快照。");
  const sourceHash = hash(baseBytes);
  const images = new Map();
  for (const reviewed of reviewSnapshots) collectReviewedImages(snapshot, sourceHash, reviewed, images);
  return projectWithImages(snapshot, images);
}

function collectReviewedImages(snapshot, sourceHash, reviewed, images) {
  if (reviewed?.photoReviewSource !== sourceHash || reviewed.date !== snapshot.date
    || !Array.isArray(snapshot.products) || !Array.isArray(reviewed.products)
    || reviewed.products.length !== snapshot.products.length) throw new Error("审批结果与基础快照不一致。");
  for (const [index, base] of snapshot.products.entries()) {
    const candidate = reviewed.products[index];
    if (!base || !candidate || reviewIdentity.some(key => base[key] !== candidate[key])
      || "photo" in base || "gallery" in base) throw new Error("基础规格或审批规格已变化。");
    if (!("photo" in candidate || "gallery" in candidate)) continue;
    if ((base.singleAlternativeId && !base.groupId) || !isLocalWebP(candidate.photo, 256 * 1024)
      || !Array.isArray(candidate.gallery) || !candidate.gallery.length || candidate.gallery.length > maxGalleryImages
      || !candidate.gallery.every(photo => isLocalWebP(photo, 1024 * 1024))) {
      throw new Error("审批图集含未支持的图片、数量或隐藏规格。");
    }
    if (images.has(base.id)) throw new Error("同一规格有多份已挂图审批，停止合并，避免覆盖原决定。");
    images.set(base.id, { photo: candidate.photo, gallery: candidate.gallery });
  }
}

function snapshotScript(data) {
  const escapedJson = value => JSON.stringify(value).replace(/</gu, () => "\\u003c");
  if (!data.products.some(p => p.gallery)) return `globalThis.StorefrontSnapshot = ${escapedJson(data)};`;
  // Store byte-identical photos only once without changing any approved gallery or its order.
  const photos = [];
  const indexes = new Map();
  let size = 0;
  const index = photo => {
    if (!indexes.has(photo)) {
      size += photo.length;
      if (size > 12 * 1024 * 1024) throw new Error("图集试跑超过大小上限。");
      indexes.set(photo, photos.length);
      photos.push(photo);
    }
    return indexes.get(photo);
  };
  const products = data.products.map(p => p.gallery ? { ...p, photo: index(p.photo), gallery: p.gallery.map(index) } : p);
  const packed = escapedJson({ date: data.date, products, photos });
  return `globalThis.StorefrontSnapshot = (({date, products, photos}) => ({date, products: products.map(p => p.gallery ? { ...p, photo: photos[p.photo], gallery: p.gallery.map(i => photos[i]) } : p)}))(${packed});`;
}

async function bundlePage(snapshot, data) {
  const [html, tokens, css, catalog, app] = await Promise.all(
    ["index.html", "tokens.css", "storefront.css", "catalog.js", "app.js"].map(localFile));
  const publicCatalog = replaceOnce(catalog, /^  \/\/ BEGIN LOCAL SAMPLES\r?\n[\s\S]*?^  \/\/ END LOCAL SAMPLES$/mu,
    "  const sampleProducts = [];");
  const dataScript = snapshotScript(data);
  let page = replaceOnce(html, '<link rel="stylesheet" href="tokens.css">', `<style>\n${tokens}\n${css}\n</style>`);
  page = replaceOnce(page, '<link rel="stylesheet" href="storefront.css">', "");
  for (const file of ["catalog", "app"]) page = replaceOnce(page, `<script defer src="${file}.js"></script>`, "");
  page = replaceOnce(page, '<meta charset="utf-8">', '<meta charset="utf-8">\n'
    + `  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">`);
  page = replaceOnce(page, "</body>", `<script>\n${dataScript}\n${publicCatalog}\n${app}\n</script>\n</body>`);
  // Also fail closed if an actual numeric internal ID slipped into a permitted text field.
  const pagesNumbers = new Set(page.replace(/data:image\/webp;base64,[A-Za-z0-9+/=]+/gu, "").match(/[0-9]{6,24}/gu));
  if (snapshot.products.some(item => pagesNumbers.has(item.id))) throw new Error("页面包含内部规格标识，停止演练。");
  return { bytes: Buffer.from(page, "utf8"), data };
}

async function readVerified(file, expected) {
  const bytes = await readFile(file);
  if (hash(bytes) !== expected) throw Object.assign(new Error("页面指纹不符，保留当前演练版本。"), { code: "ARTIFACT_MISMATCH" });
  return bytes;
}

async function switchArtifact(dir, step, file, expected) {
  const bytes = await readVerified(file, expected);
  const staging = join(dir, `${step}.pending`);
  await writeFile(staging, bytes, { flag: "wx" });
  await readVerified(staging, expected);
  // Never fall back to a copy or unlink of the existing file when rename fails.
  const active = join(dir, "active.html");
  await rename(staging, active);
  await readVerified(active, expected);
}

export async function rehearseRelease(outputRoot, previous, candidate) {
  const [oldPage, nextPage] = await Promise.all([buildPublicPage(previous), buildPublicPage(candidate)]);
  if (nextPage.data.date <= oldPage.data.date) throw new Error("候选批次必须晚于演练旧版。");
  if (!(await lstat(outputRoot)).isDirectory() || await realpath(outputRoot) !== resolve(outputRoot)) {
    throw new Error("演练输出根目录必须是本地目录，不能重定向。");
  }
  const dir = await mkdtemp(join(outputRoot, "public_release_rehearsal-"));
  const oldCopy = join(dir, "previous.html"), nextCopy = join(dir, "candidate.html"), damaged = join(dir, "damaged.html.pending");
  const previousHash = hash(oldPage.bytes), candidateHash = hash(nextPage.bytes);
  await writeFile(oldCopy, oldPage.bytes, { flag: "wx" });
  await writeFile(nextCopy, nextPage.bytes, { flag: "wx" });
  await switchArtifact(dir, "install", oldCopy, previousHash);
  await switchArtifact(dir, "forward", nextCopy, candidateHash);
  await writeFile(damaged, Buffer.concat([nextPage.bytes, Buffer.from("\n<!-- changed after validation -->\n")]), { flag: "wx" });
  try {
    await switchArtifact(dir, "broken", damaged, candidateHash);
    throw new Error("损坏候选未被拒绝，演练失败。");
  } catch (error) {
    if (error.code !== "ARTIFACT_MISMATCH") throw error;
  }
  await readVerified(join(dir, "active.html"), candidateHash);
  await switchArtifact(dir, "rollback", oldCopy, previousHash);
  const result = { directory: dir, from: previous.date, to: candidate.date, candidateSpecs: nextPage.data.products.length,
    previousHash, candidateHash, rejectedDamaged: true, activeAfterRollback: previous.date };
  await writeFile(join(dir, "report.json"), `${JSON.stringify(result, null, 2)}\n`, { flag: "wx" });
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const paths = process.argv.slice(2);
    const outputRoot = join(dirname(dirname(fileURLToPath(import.meta.url))), "outputs", "customer_storefront_preview");
    if (paths[0] === "--review-preview" && paths.length >= 3) {
      const approvedPaths = await Promise.all(paths.slice(2).map(path => realpath(path)));
      const root = await realpath(outputRoot);
      if (approvedPaths.some(path => dirname(dirname(path)) !== root)) throw new Error("只能读取独立审图批次目录内的审批快照。");
      const dir = dirname(approvedPaths[0]);
      const [baseBytes, ...approvedBytes] = await Promise.all([paths[1], ...approvedPaths].map(path => readFile(path)));
      const { bytes, data } = await buildReviewedPreview(baseBytes, ...approvedBytes.map(bytes => JSON.parse(bytes.toString("utf8"))));
      const output = join(dir, "reviewed_preview.html");
      await writeFile(output, bytes, { flag: "wx" });
      await readVerified(output, hash(bytes));
      const photoSpecs = data.products.filter(p => p.gallery);
      process.stdout.write(`${JSON.stringify({ output, specs: photoSpecs.length, photos: photoSpecs.reduce((sum, p) => sum + p.gallery.length, 0) })}\n`);
    } else {
      if (paths.length !== 2) throw new Error("用法：node storefront/public_release_rehearsal.mjs <旧批 JSON> <新批 JSON>，或 --review-preview <基础快照> <主批审批快照> [其他审批快照...]");
      const inputs = await Promise.all(paths.map(async path => {
        try { return JSON.parse(await readFile(path, "utf8")); }
        catch { throw new Error("本地商品快照无法读取或解析。"); }
      }));
      const result = await rehearseRelease(outputRoot, ...inputs);
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
