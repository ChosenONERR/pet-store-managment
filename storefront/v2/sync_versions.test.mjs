import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { auditNight, consume, inspectShared, trialSwitch } from "./shared_night.mjs";
import { describeAudit, reportCandidate } from "./owner_check.mjs";
import { createCatalog, productKey, readDisplay } from "./data.mjs";
import { carryDisplays, checkHistory, decodeVersion, restoreLatest, verifyCatalog } from "./sync_versions.mjs";

const day1 = "2026-12-12", day2 = "2026-12-13";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

test("只读验收按阶段定位，拒绝错批、旧任务、原表不符及核验中途变化", async () => {
  const base = await mkdtemp(join(tmpdir(), "petstar-audit-"));
  const state = join(base, "agent/state");
  await mkdir(state, { recursive: true });
  await mkdir(join(base, "outputs/customer_storefront_preview"), { recursive: true });
  const audit = (check = assert.fail) => auditNight(day2, check, base);
  const record = (part, data) => writeFile(join(state, "night_export_" + day2 + "." + part + ".json"), JSON.stringify(data));
  const claim = { day: day2, started: Date.parse("2026-12-14T00:01:00+08:00") };
  const evidence = { version: 1, task_time: "2026.12.14 00:01:01", same_store: true, single_new: true,
    scope: "all_products", page_products: 1, dialog_products: 1, task_fingerprint: hash("t"), submission_fingerprint: hash("t") };
  const ready = { ...evidence, batch_date: day2, completed_at: "2026-12-13T16:01:15Z", sha256: hash("sheet") };
  const ledger = data => writeFile(join(state, "last_healthy_night.json"),
    JSON.stringify({ date: day2, inventory_sync: { catalog_evidence: data } }));
  const night = { businessDay: day2, specs: 1, download: { recorded: true, submissionMatched: true, scopeConfirmed: true } };
  assert.equal((await auditNight("../state", assert.fail, base)).stage, "date");
  assert.equal((await audit()).stage, "claim");
  await record("claim", claim);
  assert.equal((await audit()).stage, "matched");
  await record("matched", { day: day2, evidence });
  assert.equal((await audit()).stage, "ready");
  await record("ready", ready);
  assert.equal((await audit()).stage, "ledger");
  await ledger({ ...ready, sha256: hash("different") });
  assert.equal((await audit()).stage, "ledger");
  await ledger(ready);
  await record("claim", { ...claim, started: claim.started + 9000 });
  assert.equal((await audit()).stage, "conflict");
  await record("claim", claim);
  await record("matched", { day: day1, evidence });
  assert.equal((await audit()).stage, "conflict");
  await record("matched", { day: day2, evidence });
  assert.equal((await audit(() => null)).stage, "workbook");
  assert.equal((await audit(() => night)).stage, "missing");
  assert.equal((await audit(async () => { await ledger(null); return night; })).stage, "changed");
});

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

test("日结未提交时商城可独立重试，并发只读一次，失败不发布也不泄露异常原文", async () => {
  const base = await mkdtemp(join(tmpdir(), "petstar-shared-"));
  const state = join(base, "agent/state"), output = join(base, "outputs/customer_storefront_preview");
  await mkdir(state, { recursive: true });
  await mkdir(output, { recursive: true });
  const sha256 = "a".repeat(64);
  const folder = join(output, "shared_night_" + day2 + "_" + sha256);
  const marker = join(state, "night_export_" + day2 + ".ready.json");
  await writeFile(marker, JSON.stringify({ version: 1, batch_date: day2, sha256 }));
  const run = read => consume(day2, { base, read, project: async value => ({ catalog: createCatalog(value) }) });
  const failed = await run(async () => { throw new Error("private"); });
  assert.equal(failed.status, "failed");
  assert.equal((await inspectShared(day2, base)).status, "failed");
  assert.doesNotMatch(await readFile(join(folder, "result.json"), "utf8"), /private/);
  await assert.rejects(readFile(join(folder, "candidate.json")));
  let calls = 0;
  const read = async () => {
    calls++;
    assert.equal((await inspectShared(day2, base)).status, "pending");
    assert.equal((await run(read)).status, "locked");
    const { chain, ...preview } = sample(day2, 3, 9);
    return { report: { day: day2, specs: 1, offers: { affected: 0, differences: {}, unknown: {} },
      comparison: { complete: true, galleryIssues: {} } }, preview };
  };
  const result = await run(read);
  assert.equal(result.status, "review");
  assert.equal(result.published, false);
  assert.equal(result.missing, 1);
  assert.deepEqual(await run(read), JSON.parse(JSON.stringify(result)));
  assert.equal(calls, 1);
  await writeFile(join(folder, "candidate.json"), "bad");
  await assert.rejects(run(read));
  await assert.rejects(consume(day1, { base, read }));
});

test("隔离试选只接受完整同店来源，换图待重试、回读失败、候选被替换均保留原版", async () => {
  const base = await mkdtemp(join(tmpdir(), "petstar-switch-"));
  await mkdir(join(base, "agent/state"), { recursive: true });
  const output = join(base, "outputs/customer_storefront_preview");
  await mkdir(output, { recursive: true });
  const sha256 = "a".repeat(64), task = "b".repeat(64);
  const evidence = { version: 1, batch_date: day2, sha256, page_products: 1, dialog_products: 1,
    task_time: "2026.12.14 00:01:01", completed_at: "2026-12-13T16:01:15Z",
    same_store: true, single_new: true, scope: "all_products", task_fingerprint: task, submission_fingerprint: task };
  const marker = join(base, "agent/state/night_export_" + day2 + ".ready.json");
  await writeFile(marker, JSON.stringify(evidence));
  const saved = { catalog: createCatalog(sample(day1, 6, 10)), skipped: [] };
  const { chain, ...preview } = sample(day2, 3, 9);
  const project = async input => {
    const original = createCatalog(input);
    return { catalog: { ...original,
      list(query) {
        const page = original.list(query);
        return { ...page, items: page.items.map(item => ({ ...item, thumb: "test" })) };
      },
      detail(id) { return { ...original.detail(id), thumb: "test", gallery: ["test"] }; }
    }};
  };
  const opts = { base, project, read: async () => ({ preview, report: {
    day: day2, products: 1, specs: 1, historyMatched: true, submissionMatched: true, scopeConfirmed: true,
    offers: { affected: 0, differences: {}, unknown: {} },
    membershipIssues: 0, galleries: { retry: 0 }, comparison: { complete: true, galleryIssues: {} }
  } }) };
  const result = await consume(day2, opts);
  assert.equal(result.status, "checked");
  assert.equal((await inspectShared(day2, base)).status, "checked");
  const prefix = join(base, "agent/state/night_export_" + day2);
  await writeFile(prefix + ".claim.json", JSON.stringify({ day: day2, started: Date.parse("2026-12-13T16:01:00Z") }));
  await writeFile(prefix + ".matched.json", JSON.stringify({ day: day2, evidence }));
  await writeFile(join(base, "agent/state/last_healthy_night.json"), JSON.stringify({
    date: day2, inventory_sync: { catalog_evidence: evidence }
  }));
  const audit = (specs = 1, verify) => auditNight(day2, () => ({ businessDay: day2, specs,
    download: { recorded: true, submissionMatched: true, scopeConfirmed: true } }), base, verify);
  assert.equal((await audit(2)).stage, "conflict");
  const checked = await audit();
  assert.equal(checked.stage, "checked");
  assert.equal(checked.images, undefined);
  const unavailable = await audit(1, async () => { throw Error("private"); });
  assert.equal(unavailable.stage, "images");
  assert.doesNotMatch(describeAudit(unavailable), /private|核对通过/);
  const detailed = await audit(1, async (data, date, cards, visible) => {
    assert.deepEqual([data.snapshot.date, date, cards, visible], [day2, day2, 1, 1]);
    return { pages: 1, visible, references: 2, files: 1, bytes: 42 };
  });
  assert.match(describeAudit(detailed), /去重后 1 个文件/);
  assert.match(describeAudit(checked), /一致。\n同批核对通过/);
  assert.doesNotMatch(JSON.stringify(checked), /[a-f0-9]{64}|task_time|inventory_sync/);
  const review = describeAudit({ ...checked, stage: "review", scope: false,
    offers: { affected: 1, differences: { stock: 1 }, unknown: { price: 1 } } });
  assert.match(review, /全店范围 未核实/);
  assert.match(review, /库存不同 1、原价无法核实 1/);
  assert.match(review, /保留原版/);
  assert.equal(await reportCandidate(day2, opts, assert.fail), 0);
  assert.equal((await inspectShared(day1, base)).status, "missing");
  const switched = await trialSwitch(day2, saved, opts);
  assert.equal(switched.catalog.date, day2);
  assert.equal(saved.catalog.date, day1);
  assert.equal(await trialSwitch(day2, saved, { ...opts, project: async () => { throw Error(); } }), saved);
  const folder = join(output, "shared_night_" + day2 + "_" + sha256);
  const changed = await audit(1, async () => {
    await writeFile(join(folder, "result.json"), JSON.stringify({ ...result, status: "review" }));
  });
  assert.equal(changed.stage, "changed");
  await writeFile(join(folder, "result.json"), JSON.stringify(result));
  const rows = [{ code: "2089", name: "猫条", spec: "盒", reason: "未核实单件原价" }];
  const unpriced = { ...result, status: "review", unpriced: 1, priceKey: hash("one") };
  await writeFile(join(folder, "result.json"), JSON.stringify(unpriced));
  const priceOptions = { base, project: async () => ({ catalog: {
    date: day2, unknownPrices: rows, unpricedDigest: hash("one"), private: "not exported"
  } }) };
  const writes = [];
  assert.equal(await reportCandidate(day2, priceOptions, data => writes.push(data)), 1);
  assert.deepEqual(writes, [{ date: day2, unknownPrices: rows }]);
  await assert.rejects(reportCandidate(day1, priceOptions, assert.fail));
  for (const change of [{ priceKey: hash("two") }, { scopeConfirmed: false }, { unpriced: 2 }]) {
    await writeFile(join(folder, "result.json"), JSON.stringify({ ...unpriced, ...change }));
    if (change.scopeConfirmed === false) {
      assert.deepEqual((await inspectShared(day2, base)).proof, { history: true, receipt: true, scope: false });
    }
    await assert.rejects(reportCandidate(day2, priceOptions, assert.fail));
  }
  for (const change of [{ galleries: { retry: 1 } }, { membershipIssues: 1 }, { historyMatched: false },
                         { offers: undefined }, { offers: { affected: 0, differences: { price: 1 }, unknown: {} } },
                         { offers: { affected: 1, differences: { stock: 1 }, unknown: {} } },
                         { status: "review" }, { specs: 2 }, { day: day1 }]) {
    await writeFile(join(folder, "result.json"), JSON.stringify({ ...result, ...change }));
    assert.notEqual((await inspectShared(day2, base)).status, "checked");
    assert.equal(await trialSwitch(day2, saved, opts), saved);
  }
  await writeFile(join(folder, "result.json"), JSON.stringify(result));
  await writeFile(marker, JSON.stringify({ ...evidence, same_store: false }));
  assert.equal(await trialSwitch(day2, saved, opts), saved);
  await writeFile(marker, JSON.stringify(evidence));
  await writeFile(join(folder, "candidate.json"), "tampered");
  assert.equal((await inspectShared(day2, base)).status, "invalid");
  assert.equal(await trialSwitch(day2, saved, opts), saved);
});

test("试算按归组后规格逐个回读，不漏掉缺图、库存异常或不完整的分页", () => {
  const catalog = createCatalog(sample(day2, 3, 9));
  assert.deepEqual(verifyCatalog(catalog), { pictured: 0, missingOptions: 0 });
  assert.throws(() => verifyCatalog({ ...catalog, detail: id => ({ ...catalog.detail(id), quantity: -1 }) }));
  assert.throws(() => verifyCatalog({ ...catalog, list: () => ({ ...catalog.list(), total: 2 }) }));
  assert.throws(() => verifyCatalog({ ...catalog, variantSummary: { visible: 2 } }));
});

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

