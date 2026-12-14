// Private local inventory history. No merchant, scheduler or live-site entry point.
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rename } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { projectSyncPayload, readSyncPayload } from "./data.mjs";

const root = fileURLToPath(new URL("../../outputs/customer_storefront_preview/sync_versions", import.meta.url));
const reference = "2026-12-12";
const maxBytes = 4 * 1024 * 1024;
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const dayPattern = /^\d{4}-\d{2}-\d{2}$/u;
const digestPattern = /^[a-f0-9]{64}$/u;

function validate(payload, day) {
  const { snapshot, chain, reports, sourceRows, reuse, tree } = payload;
  let last = reference;
  for (const [date, hash] of chain) {
    if (!dayPattern.test(date) || date <= last || !digestPattern.test(hash))
      throw new Error("历史批次日期或指纹异常。");
    last = date;
  }
  if (day !== last || snapshot.date !== day || !reports.length || reports.at(-1).to !== day
      || !Array.isArray(tree) || !tree.length || !Array.isArray(reuse)
      || !sourceRows.length || sourceRows.length !== snapshot.products.length
      || sourceRows.length !== reports.at(-1).active)
    throw new Error("商品版本日期或覆盖不一致。");
}

function checkMembership(payload, previous) {
  if (!payload.chain.length) return;
  const parents = payload.skuParents;
  if (!parents || typeof parents !== "object" || Array.isArray(parents)
      || Object.keys(parents).length !== payload.reports.at(-1).total
      || Object.entries(parents).some(([sku, id]) => !/^\d{6,24}$/u.test(sku)
        || typeof id !== "string" || !digestPattern.test(id))
      || payload.sourceRows.some(row => !Object.hasOwn(parents, row.skuId)))
    throw new Error("缺少完整的同批规格归属，不能保存。请附带已核验分类的图集批次。");
  if (previous?.skuParents) {
    if (payload.chain.length > previous.chain.length + 1
        || Object.entries(previous.skuParents).some(([sku, id]) => parents[sku] !== id))
      throw new Error("跳过批次或原规格的父商品发生变化，保留上一版。");
  }
}

export function checkHistory(payload, previous) {
  const day = payload.snapshot.date;
  validate(payload, day);
  if (!previous) {
    if (day !== reference) throw new Error("请先保存本机基准版本。");
    return;
  }
  const prior = previous.snapshot.date;
  if (day < prior || JSON.stringify(payload.chain.slice(0, previous.chain.length)) !== JSON.stringify(previous.chain))
    throw new Error("日期倒退或历史交付链不一致，已保留原版本。");
  if (day === prior && JSON.stringify(payload) !== JSON.stringify(previous))
    throw new Error("同日内容不同，已保留原版本。");
  if (day !== prior) checkMembership(payload, previous);
}

export function decodeVersion(bytes, digest, day) {
  if (bytes.length > maxBytes || sha(bytes) !== digest) throw new Error("本机版本指纹异常。");
  const payload = JSON.parse(bytes);
  validate(payload, day);
  return payload;
}

async function directory(path) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("本机版本目录异常。");
}

async function days() {
  await directory(root);
  return (await readdir(root)).filter(day => dayPattern.test(day)).sort().reverse();
}

async function readVersion(path, day) {
  await directory(path);
  const names = await readdir(path);
  if (names.length !== 1 || !/^[a-f0-9]{64}\.json$/u.test(names[0])) throw new Error("版本文件异常。");
  const file = join(path, names[0]);
  const info = await lstat(file);
  if (!info.isFile() || info.size > maxBytes) throw new Error("版本大小异常。");
  return decodeVersion(await readFile(file), names[0].slice(0, 64), day);
}

async function verify(payload) {
  if (payload.skuParents !== undefined) checkMembership(payload);
  const { catalog, reports } = await projectSyncPayload(payload, { fullGallery: true });
  const counts = verifyCatalog(catalog);
  if (catalog.date === reference && (catalog.list().total !== 821 || counts.pictured !== 821))
    throw new Error("基准商品或图集不完整。");
  return { catalog, reports, ...counts };
}

export function verifyCatalog(catalog) {
  const seen = new Set();
  const reachable = new Set();
  let offset = 0, pictured = 0, missingOptions = 0;
  do {
    const page = catalog.list({ offset, mode: "browse" });
    for (const { id, thumb } of page.items) {
      const item = catalog.detail(id);
      if (seen.has(id) || !Number.isInteger(item?.quantity) || item.quantity < 0
          || item.inStock !== (item.quantity > 0) || Boolean(thumb) !== Boolean(item.gallery.length))
        throw new Error("版本回读时发现商品、库存或图片异常。");
      seen.add(id);
      if (catalog.variantSummary) {
        const members = item.variantCount ? item.variants : [item];
        if (members.length !== (item.variantCount ?? 1) || !members.some(v => v.id === id))
          throw new Error("多规格列表不完整。");
        for (const member of members) {
          const detail = catalog.detail(member.id);
          if (reachable.has(member.id) || !detail || detail.spec !== member.spec
              || !Number.isSafeInteger(detail.quantity) || detail.quantity < 0
              || detail.inStock !== (detail.quantity > 0) || Boolean(detail.thumb) !== Boolean(detail.gallery.length))
            throw new Error("多规格详情重复、缺失或库存图集异常。");
          reachable.add(member.id);
          if (member.id !== id && !detail.thumb) missingOptions++;
        }
      }
      if (thumb) pictured++;
    }
    offset = page.nextOffset;
    if (offset === null && seen.size !== page.total) throw new Error("商品分页回读不完整。");
  } while (offset !== null);
  if (!seen.size || seen.size !== catalog.list().total)
    throw new Error("基准商品或图集不完整。");
  if (catalog.variantSummary && reachable.size !== catalog.variantSummary.visible)
    throw new Error("多规格分页回读未覆盖全部可见规格。");
  return { pictured, missingOptions };
}

export async function restoreLatest(dates, read) {
  const skipped = [];
  for (const day of dates) {
    try {
      return { ...await read(day), skipped };
    } catch {
      skipped.push(day);
    }
  }
  throw new Error("没有通过回读的本机版本，请核对商品记录和共享图集。");
}

export async function restoreSync() {
  const dates = await days().catch(() => { throw new Error("请先保存本机基准版本或检查版本目录权限。"); });
  return restoreLatest(dates, async day => verify(await readVersion(join(root, day), day)));
}

export function carryDisplays(payload, previous) {
  if (!previous?.imageUpdates) return payload;
  const steps = payload.chain.length - previous.chain.length;
  if (steps < 0 || steps > 1 ||
      JSON.stringify(payload.chain.slice(0, previous.chain.length)) !== JSON.stringify(previous.chain))
    throw new Error("已有增量图集，请逐批衔接同一条商品交付链。");
  const keep = new Set(steps ? payload.carryImages : Object.keys(previous.imageUpdates));
  const retained = Object.entries(previous.imageUpdates).filter(([id]) => keep.has(id));
  if (!retained.length) return payload;
  return { ...payload, imageUpdates: { ...Object.fromEntries(retained), ...payload.imageUpdates } };
}

export async function withSavedImages(payload) {
  const [latest] = await days().catch(error => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  if (!latest) return payload;
  const previous = await readVersion(join(root, latest), latest);
  if (previous.skuParents || payload.skuParents) checkMembership(payload, previous);
  return carryDisplays(payload, previous);
}

export async function saveSync(args) {
  let payload = await readSyncPayload(args);
  const day = payload.snapshot.date;
  validate(payload, day);
  await mkdir(root, { recursive: true, mode: 0o700 });
  const [latest] = await days();
  const previous = latest ? await readVersion(join(root, latest), latest) : null;
  payload = carryDisplays(payload, previous);
  checkHistory(payload, previous);
  if (day === latest) return { ...await verify(previous), saved: false };

  const bytes = Buffer.from(JSON.stringify(payload));
  const staging = await mkdtemp(join(root, ".pending-"));
  const stream = await open(join(staging, sha(bytes) + ".json"), "wx", 0o600);
  try {
    await stream.writeFile(bytes);
    await stream.sync();
  } finally {
    await stream.close();
  }
  const checked = await verify(await readVersion(staging, day));
  if ((await days())[0] !== latest) throw new Error("已有其他同步完成，请重新核对。");
  await rename(staging, join(root, day));
  return { ...checked, saved: true };
}

