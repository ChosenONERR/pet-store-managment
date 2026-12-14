import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, writeFile, readdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeIndex, webpPrefix } from "./shop_index.mjs";
import { openTrial } from "./cloud_store.mjs";
import { preparePrivateAudit, prepareTransfer, sendTrial, transferChecked } from "./sync_transfer.mjs";
import { startStorefrontV2 } from "./preview.mjs";
import { auditCatalog, checkManifest, cloudCatalog, sha } from "./cloud_catalog.mjs";
import { consume } from "./shared_night.mjs";
import { verifyNightImages } from "./owner_check.mjs";
import { validateDaily } from "./trial_daily.mjs";

test("private daily trial requires both checked receipts and the pinned input", () => {
  const day = "2026-12-14", digest = "a12abbfc2061e982bc6c1e3f97586bd6e20dee6a62f6c299bbab5e032e461dd3";
  const pointer = { day, key: sha("petstar:storefront:daily:v1:" + day), digest };
  const ok = { day, digest, status: "checked", coverageVerified: true,
    missing: 0, unpriced: 0, ambiguous: 0, galleryIssues: 0, membershipIssues: 0 };
  const data = Buffer.from("{}");
  assert.throws(() => validateDaily({ ...pointer, key: sha("manual") }, ok, ok, data), /候选内容已变化/);
  for (const patch of [{ status: "review" }, { coverageVerified: false }, { unpriced: 1 }, { digest: sha(data) }]) {
    assert.throws(() => validateDaily(pointer, { ...ok, ...patch }, ok, data), /未通过/);
    assert.throws(() => validateDaily(pointer, ok, { ...ok, ...patch }, data), /未通过/);
  }
  assert.throws(() => validateDaily(pointer, ok, ok, data), /指纹不符/);
});

const day = "2026-12-12";
const picture = webpPrefix + "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
const second = webpPrefix + (await readFile(new URL("sign.webp", import.meta.url))).toString("base64");
function catalog(date = day, price = 8, photo = picture, zeroLast = false) {
  const key = n => "p-" + String(n).padStart(39, "0");
  const tree = [["猫咪主粮", ["成猫", "幼猫"]], ["推荐", []]];
  const index = makeIndex(date, Array.from({ length: 7 }, (_, n) => {
    const id = key(n + 1);
    const item = { id, code: "1234", name: n < 2 ? "猫粮" : "模拟商品" + n,
      spec: (n + 1) + "kg", category: "猫咪主粮", inStock: n !== 0, originalPrice: 18,
      discountPrice: price, shelf: 1, thumb: "/media/thumb/" + id };
    return { item, single: true, quantity: n, sales: zeroLast && n === 6 ? 0 : 123456 + n,
      product: { ...item, brand: "测试", groupId: n < 2 ? "private-parent" : null, cost: "private-cost",
        paths: ["推荐", "猫咪主粮>" + (n ? "成猫" : "幼猫")], photo: picture, gallery: [photo, picture] } };
  }), tree);
  index.variantSummary = { visible: 7, ambiguous: 0 };
  return index;
}
const temp = () => mkdtemp(join(tmpdir(), "petstar-v2-trial-"));

test("店主离线回读覆盖多规格和翻页，重复图片按内容计一次，损坏或缺图拒绝通过", async () => {
  const check = input => verifyNightImages({}, day, 6, 7, async (_, options) => {
    assert.equal(options.fullGallery, true);
    return { catalog: input };
  });
  const view = catalog();
  const stats = await check(view);
  assert.deepEqual(stats, { pages: 2, visible: 7, references: 21, files: 1,
    bytes: Buffer.from(picture.slice(webpPrefix.length), "base64").length });
  await assert.rejects(check({ ...view, date: "2026-12-13" }));
  await assert.rejects(check({ ...view, media: () => Buffer.from("invalid") }));
  await assert.rejects(check({ ...view, media: (kind, id, n) => n === 1 ? null : view.media(kind, id, n) }));
  await assert.rejects(check({ ...view, detail: id => ({ ...view.detail(id), name: "不一致" }) }));
});

test("多件价往返后仍有起购门槛，不允许转为单买、归组或丢失门槛", () => {
  const { doc, image } = prepareTransfer(catalog());
  const row = doc.rows.at(-1);
  row.minimum = 10;
  assert.throws(() => checkManifest(doc));
  row.single = false;
  const view = cloudCatalog(doc, image);
  assert.equal(view.detail(row.id).minimum, 10);
  assert.equal(view.detail(row.id).shortStock, true);
  row.group = row.id;
  assert.throws(() => checkManifest(doc));
  row.group = null;
  delete row.minimum;
  assert.throws(() => checkManifest(doc));
});

test("按条售卖的五条装传输后按分重新算盒价，拒绝包装错位和未核实原价", () => {
  const { doc, image } = prepareTransfer(catalog());
  const row = doc.rows.at(-1);
  Object.assign(row, { minimum:5, stripsPerBox:5, single:false, originalPrice:null, discountPrice:1.97 });
  const detail = () => cloudCatalog(doc, image).detail(row.id);
  assert.equal(detail().boxLabel, "5 条起购 · 1 盒 ¥9.85");
  row.discountPrice = 2.01;
  assert.equal(detail().boxLabel, "5 条起购 · 1 盒 ¥10.05");
  row.minimum = 10;
  assert.throws(detail);
  row.minimum = 5;
  row.originalPrice = 30;
  assert.throws(detail);
  row.originalPrice = row.discountPrice = null;
  assert.throws(detail);
});

test("私有验收只允许明确多件起购的空价，不能交给换版入口", () => {
  const { doc, image } = preparePrivateAudit(catalog());
  assert.throws(() => checkManifest(doc));
  const row = doc.rows.at(-1);
  row.originalPrice = row.discountPrice = null;
  assert.throws(() => auditCatalog(doc, image));
  row.single = false;
  const view = auditCatalog(doc, image);
  assert.equal(view.detail(row.id).originalPrice, null);
  assert.equal(view.detail(row.id).discountPrice, null);
  assert.deepEqual(view.detail(row.id).variants, []);
  assert.throws(() => checkManifest({ ...doc, version:1 }));
  row.quantity = -1;
  assert.throws(() => auditCatalog(doc, image));
});

test("传输排序不会把零销量带入热销区", () => {
  const { doc, image } = prepareTransfer(catalog(day, 8, picture, true));
  assert.equal(doc.rows.at(-1).rank, 0);
  const view = cloudCatalog(doc, image);
  assert.equal(view.list({ mode:"hot" }).total, 5);
});

test("合成共享批次通过核实后才可交付，重试锁存在时拒绝切换", async () => {
  const destination = await temp(), date = "2026-12-13";
  const sha256 = sha("sheet"), task = sha("task");
  const evidence = { version: 1, batch_date: date, sha256, page_products: 6, dialog_products: 6,
    same_store: true, single_new: true, scope: "all_products", task_fingerprint: task, submission_fingerprint: task };
  async function fixture(offers) {
    const base = await temp();
    await mkdir(join(base, "agent/state"), { recursive: true });
    await mkdir(join(base, "outputs/customer_storefront_preview"), { recursive: true });
    await writeFile(join(base, "agent/state/night_export_" + date + ".ready.json"), JSON.stringify(evidence));
    return { base, project: async () => ({ catalog: catalog(date) }), read: async () => ({
      report: { day: date, products: 6, specs: 7, historyMatched: true, submissionMatched: true, scopeConfirmed: true,
        offers, membershipIssues: 0, galleries: { retry: 0 }, comparison: { complete: true, galleryIssues: {} } },
      preview: { snapshot: { date }, skuParents: Object.fromEntries(Array.from({ length: 7 }, (_, i) => [i, i])) }
    }) };
  }
  const saved = { catalog: catalog(), skipped: [] };
  // Even with a valid receipt and explicit scope, one drifting SKU must block delivery.
  const drift = { affected: 1, differences: { stock: 1 }, unknown: { price: 1 } };
  const driftOptions = await fixture(drift);
  const review = await consume(date, driftOptions);
  assert.equal(review.status, "review");
  assert.deepEqual(review.offers, drift);
  await assert.rejects(transferChecked(date, saved, destination, driftOptions));
  const verified = await fixture({ affected: 0, differences: {}, unknown: {} });
  assert.equal((await consume(date, verified)).status, "checked");
  assert.equal((await transferChecked(date, saved, destination, verified)).date, date);
  await writeFile(join(verified.base, "outputs/customer_storefront_preview/shared_night_" + date + "_" + sha256, "running.pending"), "");
  await assert.rejects(transferChecked(date, saved, destination, verified));
  assert.equal((await (await openTrial(destination)).current()).catalog.date, date);
});

test("跨进程增量交付，网页回读分类、搜索、多规格和有序图集，价格更新不重发图", async () => {
  const root = await temp();
  const source = catalog(), packet = prepareTransfer(source);
  assert.doesNotMatch(JSON.stringify(packet.doc), /private-|123456|data:image/);
  const first = await sendTrial(packet, root);
  assert.equal(first.sent, 1);
  const again = await sendTrial(packet, root);
  assert.equal(again.sent, 0);
  assert.equal(again.changed, false);
  const store = await openTrial(root);
  const { catalog: remote } = await store.current();
  const { server, url } = await startStorefrontV2(store.follow());
  try {
    for (const query of [{ q: "猫粮" }, { mode: "hot" }, { mode: "browse", offset: "5" },
                         { category: "猫咪主粮", subcategory: "幼猫" }, { category: "推荐" }]) {
      const r = await fetch(url + "/api/catalog?" + new URLSearchParams(query));
      assert.deepEqual(await r.json(), source.list(query));
    }
    const id = remote.list({ q: "猫粮" }).items[0].id;
    const detail = await (await fetch(url + "/api/product/" + id)).json();
    assert.deepEqual(detail, source.detail(id));
    assert.equal(detail.variants.length, 2);
    assert.deepEqual(Buffer.from(await (await fetch(url + detail.gallery[1])).arrayBuffer()), source.media("thumb", id));
    assert.equal((await fetch(url + "/v-0000000001")).status, 404);
    const newer = prepareTransfer(catalog("2026-12-13", 7));
    assert.equal((await sendTrial(newer, root)).sent, 0);
    const price = async () => (await (await fetch(url + "/api/product/" + id)).json()).discountPrice;
    assert.deepEqual(await Promise.all([price(), price()]), [7, 7]);
    await assert.rejects(sendTrial(packet, root));
    await assert.rejects(sendTrial(prepareTransfer(catalog("2026-12-13", 9)), root));
    await assert.rejects(store.rollback(packet.key));
    assert.equal(await store.rollback(newer.key), day);
    assert.equal(await price(), 8);
  } finally { server.close(); server.closeAllConnections(); }
});

test("中断、损坏和错位均保旧，变化图只传一次，坏版本重启回退，重试修复", async () => {
  const root = await temp(), store = await openTrial(root);
  const old = prepareTransfer(catalog());
  await store.receive(old.doc, old.key, old.image);
  const next = prepareTransfer(catalog("2026-12-13", 9, second));
  await assert.rejects(store.receive(next.doc, next.key, () => { throw Error("中断"); }));
  await assert.rejects(store.receive(next.doc, next.key, () => Buffer.from("坏图")));
  await assert.rejects(store.receive(next.doc, old.key, assert.fail));
  assert.equal((await store.current()).key, old.key);
  assert.equal((await sendTrial(next, root)).sent, 1);
  const remote = (await store.current()).catalog;
  const id = remote.list().items[0].id;
  assert.notDeepEqual(await remote.media("gallery", id, 0), await remote.media("gallery", id, 1));
  await writeFile(join(root, next.doc.rows[0].gallery[0] + ".webp"), "bad");
  const recovered = await (await openTrial(root)).current();
  assert.equal(recovered.key, old.key);
  assert.equal(recovered.fallback, true);
  assert.equal((await sendTrial(next, root)).sent, 1);
  assert.equal((await store.current()).fallback, false);
});

test("候选缺证、夹带内部字段、错误图片键和重复规格不得生成版本", async () => {
  const root = await temp(), store = await openTrial(root);
  const packet = prepareTransfer(catalog());
  for (const change of [{ cost: 5 }, { thumb: "../other" }, { quantity: -1 }, { spec: "2kg" }]) {
    const doc = structuredClone(packet.doc);
    Object.assign(doc.rows[0], change);
    await assert.rejects(store.receive(doc, sha(JSON.stringify(doc)), assert.fail));
  }
  await assert.rejects(transferChecked("2026-12-13", { catalog: catalog(), skipped: [] }, root, { base: root }));
  assert.deepEqual(await readdir(root), []);
});
