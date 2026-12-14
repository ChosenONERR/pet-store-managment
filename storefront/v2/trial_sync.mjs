// One shot only; no scheduled task, public server, version write or notification.
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { projectSyncPayload } from "./data.mjs";
import { restoreSync, verifyCatalog } from "./sync_versions.mjs";

const [day, seconds = "0", ...extra] = process.argv.slice(2);
if (extra.length || !/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day))
    || new Date(day).toISOString().slice(0, 10) !== day
    || !/^\d{1,3}$/.test(seconds) || Number(seconds) > 600)
  throw new Error("用法：node storefront/v2/trial_sync.mjs YYYY-MM-DD [等待秒数 0-600]");
const clock = () => new Date().toLocaleTimeString("zh-CN", { timeZone: "Asia/Shanghai" });
const python = process.env.PETSTAR_STOREFRONT_PYTHON || (process.platform === "win32"
  ? process.env.USERPROFILE + "/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe" : "python3");
const script = fileURLToPath(new URL("trial_sync.py", import.meta.url));
console.log(clock(), "本机试算，等待秒数", seconds);
await delay(Number(seconds) * 1000);
console.log(clock(), "开始", day);
try {
  const { stdout } = await promisify(execFile)(python, ["-B", "-X", "utf8", script, day],
    { windowsHide: true, timeout: 600000, maxBuffer: 4 * 1024 * 1024 });
  const { report, preview } = JSON.parse(stdout);
  console.log(JSON.stringify(report));
  if (!preview || !report.comparison.complete || preview.snapshot.date !== day) {
    process.exitCode = 2;
  } else {
    const { catalog } = await projectSyncPayload(preview, { fullGallery: true });
    const counts = verifyCatalog(catalog);
    const cards = catalog.list().total;
    const missing = cards - counts.pictured + counts.missingOptions;
    console.log(JSON.stringify({ cards, ...catalog.variantSummary, missing, unpriced: catalog.unknownPrices.length }));
    if (missing || catalog.unknownPrices.length || catalog.variantSummary.ambiguous
        || Object.keys(report.comparison.galleryIssues).length || !report.historyMatched
        || !report.submissionMatched || !report.scopeConfirmed) process.exitCode = 2;
  }
} catch (err) {
  console.error(err.stderr?.match(/试算停止：\w+ \(\w+:\d+\)/u)?.[0] || "试算未完成，请核对日结原表、浏览器与本机依赖。");
  process.exitCode = 1;
}
const saved = await restoreSync();
console.log(clock(), "未换版，留存回读", saved.catalog.date, saved.pictured, "/", saved.catalog.list().total);
if (saved.skipped.length) process.exitCode = 1;
