import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createCatalog, productKey, readDisplay } from "./data.mjs";
import { carryDisplays, checkHistory, decodeVersion, restoreLatest } from "./sync_versions.mjs";

const day1 = "2026-12-12", day2 = "2026-12-13";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

test("图集只跨相邻同身份批次保留，失败沿用，明确撤图不复活", () => {
  const sku = "80000000001";
  const before = { ...sample(day1, 5, 10), imageUpdates: { [sku]: { batch: "gallery_fetch-12345678" } } };
  const next = { ...sample(day2, 3, 9), carryImages: [sku], imageUpdates: {} };
  assert.deepEqual(carryDisplays(next, before).imageUpdates, before.imageUpdates);
  assert.deepEqual(carryDisplays({ ...next, carryImages: [] }, before).imageUpdates, {});
  const cleared = carryDisplays({ ...next, imageUpdates: { [sku]: null } }, before);
  const third = { ...next, chain: [...next.chain, ["2026-12-14", "b".repeat(64)]] };
  assert.equal(carryDisplays(third, cleared).imageUpdates[sku], null);
  assert.throws(() => carryDisplays(third, before));
  assert.deepEqual(carryDisplays(cleared, cleared), cleared);
});

test("逐图校验 WebP 与内容指纹，拒绝越界、损坏和调包", async () => {
  const raw = Buffer.from("UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA", "base64");
  const files = { lstat: async () => ({ isDirectory: () => true, isFile: () => true, size: raw.length }),
    readFile: async () => raw };
  const input = { batch: "gallery_fetch-12345678", thumb: hash(raw), images: [hash(raw)] };
  const view = await readDisplay(input, files);
  assert.equal(view.photo, view.gallery[0]);
  await assert.rejects(readDisplay({ ...input, batch: "../bad" }, files));
  await assert.rejects(readDisplay({ ...input, images: ["0".repeat(64)] }, files));
  raw[0] = 0;
  await assert.rejects(readDisplay({ ...input, thumb: hash(raw) }, files));
});

function sample(date, quantity, price, sku = "80000000001") {
  const product = { id: sku, code: "2089", brand: "", name: "猫条", spec: "盒", category: "用品",
    inStock: quantity > 0, priceKind: "regular", price, minimum: 1 };
  return {
    snapshot: { date, version: 1, products: [product] },
    chain: date === day1 ? [] : [[date, "a".repeat(64)]],
    reports: [{ to: date, active: 1, total: 1 }],
    ...(date === day1 ? {} : { skuParents: { [sku]: "c".repeat(64) } }),
    tree: [["用品", []]], reuse: [],
    sourceRows: [{ ...product, skuId: sku, quantity, originalPrice: price, paths: ["用品"] }],
  };
}

test("跨日保留稳定购物车键，换规格不跟随复用的货号", () => {
  const before = sample(day1, 8, 12);
  const next = sample(day2, 2, 10);
  checkHistory(before, null);
  checkHistory(next, before);
  const key = productKey("80000000001");
  assert.equal(createCatalog(before).detail(key).quantity, 8);
  const item = createCatalog(next).detail(key);
  assert.equal(item.quantity, 2);
  assert.equal(item.originalPrice, 10);
  assert.equal(createCatalog(sample(day2, 2, 10, "80000000002")).detail(key), null);
});

test("同日幂等，拒绝历史分叉、同日冲突和倒序", () => {
  const old = sample(day1, 8, 12);
  const next = sample(day2, 2, 10);
  checkHistory(structuredClone(next), next);
  assert.throws(() => checkHistory(next, null));
  assert.throws(() => checkHistory(old, next));
  assert.throws(() => checkHistory(sample(day2, 9, 10), next));
  const third = sample("2026-12-14", 8, 10);
  assert.throws(() => checkHistory(third, next));
  third.chain.unshift(...next.chain);
  checkHistory(third, next);
});

test("核对全部归属，原规格下架后不能换绑父商品", () => {
  const old = sample(day1, 4, 10);
  const next = sample(day2, 3, 9);
  for (const skuParents of [undefined, {}, { "80000000001": "bad" }, { "80000000002": "c".repeat(64) }])
    assert.throws(() => checkHistory({ ...next, skuParents }, old), /完整/);
  const third = sample("2026-12-14", 1, 8, "80000000002");
  third.chain.unshift(...next.chain);
  assert.throws(() => checkHistory(third, next), /父商品/);
  third.reports[0].total++;
  third.skuParents["80000000001"] = "d".repeat(64);
  assert.throws(() => checkHistory(third, next), /父商品/);
  third.skuParents["80000000001"] = "c".repeat(64);
  checkHistory(third, next);
});

test("新版本损坏时退回最近成功版本；全部失败则拒绝", async () => {
  const first = Buffer.from(JSON.stringify(sample(day1, 8, 12)));
  const second = Buffer.from(JSON.stringify(sample(day2, 2, 10)));
  const read = day => {
    const payload = day === day2
      ? decodeVersion(second.subarray(0, 40), hash(second), day)
      : decodeVersion(first, hash(first), day);
    return { catalog: createCatalog(payload) };
  };
  const { catalog, skipped } = await restoreLatest([day2, day1], read);
  assert.deepEqual(skipped, [day2]);
  assert.equal(catalog.date, day1);
  assert.equal(catalog.detail(productKey("80000000001")).quantity, 8);
  assert.throws(() => decodeVersion(first, hash(first), day2));
  await assert.rejects(restoreLatest([day2], read));
});

