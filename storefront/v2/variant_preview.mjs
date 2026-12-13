// Manual reference-only overlay. Never read by restoreSync, the scheduler or the public site.
import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import { productKey, projectSyncPayload } from "./data.mjs";
import { serveMiniCatalog } from "./mini_local.mjs";
import { decodeVersion } from "./sync_versions.mjs";

const root = fileURLToPath(new URL("../../outputs/customer_storefront_preview", import.meta.url));

async function readLocal(file, limit) {
  const info = await lstat(file);
  if (!info.isFile() || info.size > limit || await realpath(file) !== file)
    throw new Error("规格核对文件异常。");
  return readFile(file);
}

export function overlay(payload, groups) {
  const { snapshot, sourceRows } = payload;
  const products = new Map(snapshot.products.map(p => [p.id, p]));
  const rows = new Map(sourceRows.map(row => [row.skuId, row]));
  const links = new Map();
  if (!Array.isArray(groups) || !groups.length) throw new Error("缺少规格组。");
  for (const [index, members] of groups.entries()) {
    if (!Array.isArray(members) || members.length < 2) throw new Error("规格组不完整。");
    const labels = new Set();
    for (const key of members) {
      const product = products.get(key);
      const label = product?.spec?.normalize("NFKC").replace(/\s+/gu, "").toLowerCase();
      if (!label || labels.has(label) || links.has(key) || product.groupId || product.singleAlternativeId
          || rows.get(key)?.minimum !== 1 || product.name !== products.get(members[0]).name)
        throw new Error("规格冲突、起购档或归属不一致。");
      labels.add(label);
      links.set(key, "preview:" + index);
    }
  }
  return { ...payload, snapshot: { ...snapshot, products: snapshot.products.map(p =>
    links.has(p.id) ? { ...p, groupId: links.get(p.id), minimum: 1 } : p) } };
}

function verify(before, after, groups) {
  const expected = new Map();
  for (const group of groups) {
    const ids = group.map(productKey).sort();
    for (const id of ids) expected.set(id, ids);
  }
  const seen = new Set();
  let offset = 0, cards = 0;
  do {
    const page = after.list({ mode: "browse", offset });
    for (const card of page.items) {
      cards++;
      const ids = expected.get(card.id) ?? [card.id];
      for (const id of ids) {
        const detail = after.detail(id);
        const prior = before.detail(id);
        if (seen.has(id) || !detail || !prior?.gallery.length)
          throw new Error("规格重复、缺失或无图。");
        if (ids.length > 1) {
          const variants = ids.map(key => ({ id: key, spec: before.detail(key)?.spec }));
          prior.variants = variants;
          prior.variantCount = ids.length;
          detail.variants.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
        }
        if (!isDeepStrictEqual(detail, prior))
          throw new Error("分组后出现遗漏、重复或详情变化。");
        seen.add(id);
      }
    }
    offset = page.nextOffset;
  } while (offset !== null);
  if (seen.size !== 821 || seen.size !== before.list().total || cards !== after.list().total
      || seen.size !== cards + expected.size - groups.length)
    throw new Error("分组后覆盖不一致。");
  return { cards, groups: groups.length, members: expected.size, reachable: seen.size };
}

export async function loadVariantPreview(name) {
  const match = /^variant_check_([a-f0-9]{64})\.json$/u.exec(name);
  if (!match) throw new Error("请指定核对文件名。");
  const raw = await readLocal(join(root, name), 128 * 1024);
  if (createHash("sha256").update(raw).digest("hex") !== match[1]) throw new Error("核对文件已变化。");
  const { version, date, businessDay, digest, groups } = JSON.parse(raw);
  if (version !== 1 || date !== "2026-12-12" || !/^\d{4}-\d{2}-\d{2}$/u.test(businessDay)
      || businessDay < date || !/^[a-f0-9]{64}$/u.test(digest)) throw new Error("非基准批次。");
  const bytes = await readLocal(join(root, "sync_versions", date, digest + ".json"), 4194304);
  const payload = decodeVersion(bytes, digest, date);
  const before = await projectSyncPayload(payload, { fullGallery: true });
  const { catalog } = await projectSyncPayload(overlay(payload, groups), { fullGallery: true });
  return { catalog, counts: verify(before.catalog, catalog, groups) };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const mode = process.argv[3];
    if (process.argv.length > 4 || ![undefined, "--serve", "--mini"].includes(mode))
      throw new Error("请指定核对文件名，可选 --serve 或 --mini。");
    const { catalog, counts } = await loadVariantPreview(process.argv[2]);
    console.log(counts);
    if (mode) {
      const { url } = await serveMiniCatalog(catalog, mode === "--mini" ? 11696 : 0);
      console.log((mode === "--mini" ? "微信本机多规格：" : "独立规格预览：") + url + "/catalog");
    }
  } catch (error) {
    const reason = error.code === "EADDRINUSE" ? "端口已占用，请先核对已有服务。"
      : error.constructor === Error && !error.code ? error.message : "文件或服务异常。";
    console.error("多规格预览未启动：" + reason);
    process.exitCode = 1;
  }
}
