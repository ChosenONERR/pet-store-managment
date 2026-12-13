import test from "node:test";
import assert from "node:assert/strict";
import { summarize, checkOwner, canReport } from "./owner_check.mjs";

const day = "2026-12-13";
test("不按数量复用旧清单；仅同日未回退且有待核价时生成", () => {
  const saved = { catalog: { date: day, unknownPrices: [{}] }, skipped: [] };
  assert.equal(canReport(day, saved), true);
  assert.equal(canReport("2026-12-14", saved), false);
  assert.equal(canReport(day, { ...saved, skipped: [day] }), false);
  assert.equal(canReport(day, { catalog: { date: day, unknownPrices: [] } }), false);
});
const download = { submissionMatched: true, scopeConfirmed: true, historyMatched: true };
const batch = {
  night: { businessDay: day, download, hasCategoryColumns: true },
  saved: { catalog: { date: day, list: () => ({ total: 2 }), unknownPrices: [] }, pictured: 2 },
  online: true, history: { healthyNight: true, uniqueTime: true, download },
  gallery: { night: { businessDay: day }, comparison: { complete: true, galleryIssues: {} } }
};
test("检查阻止缺失证据状态误报，且不泄露核价条目", async () => {
  assert.deepEqual(summarize(day, batch).issues, []);
  const saved = { ...batch.saved, skipped: [day], pictured: 1,
    catalog: { ...batch.saved.catalog, date: "2026-12-12", unknownPrices: ["private"] } };
  const report = summarize(day, { saved, online: true });
  assert.deepEqual(report.issues.map(i => i.key),
    ["night", "history", "gallery", "rollback", "stale", "missing", "price"]);
  assert.ok(!JSON.stringify(report).includes("private"));
  await assert.rejects(checkOwner("2026-02-29"), /有效业务日/);
});
test("不以较新留存版解除旧日告警，非默认规格也查缺图", () => {
  const saved = { ...batch.saved, missingOptions: 1, catalog: { ...batch.saved.catalog, date: "2026-12-14" } };
  assert.deepEqual(summarize(day, { ...batch, saved }).issues.map(i => i.key), ["newer", "options"]);
});
test("原有日结有文件不代表已核实，独立报告图集问题", () => {
  const report = summarize(day, { ...batch, night: { ...batch.night, download: {} },
    gallery: { ...batch.gallery, comparison: { complete: true, galleryIssues: { gap: 2 } } } });
  assert.deepEqual(report.issues.map(i => i.key), ["receipt", "scope", "images"]);
});
