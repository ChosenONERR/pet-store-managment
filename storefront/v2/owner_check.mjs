import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { restoreSync } from "./sync_versions.mjs";
import { writePriceReport } from "./price_report.mjs";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));

export function summarize(day, { saved, night, history, gallery, online }) {
  const issues = [];
  const flag = (key, message) => issues.push({ key, message });
  if (!night || night.businessDay !== day) flag("night", "指定日结未完成或原表不匹配，请先核对日结。");
  else {
    if (!night.download?.submissionMatched) flag("receipt", "未确认任务回执，不能自动换版。");
    if (!night.download?.scopeConfirmed) flag("scope", "没有可核对的全店范围证明。");
    if (!night.hasCategoryColumns && !gallery?.comparison?.complete)
      flag("categories", "原表缺分类，需与同批商品列表核对。");
  }
  if (online) {
    if (!history?.healthyNight || !history.uniqueTime || !history.download?.historyMatched)
      flag("history", "下载历史没有与本次原表及任务同时匹配。");
    if (!gallery?.comparison?.complete || gallery.night?.businessDay !== day)
      flag("gallery", "商品、分类或图序核验未通过，请保留上一版。");
    else if (Object.keys(gallery.comparison.galleryIssues ?? {}).length) {
      const counts = Object.entries(gallery.comparison.galleryIssues).sort();
      issues.push({ key: "images", message: "图集存在异常，请检查商品预览。",
        fingerprint: createHash("sha256").update(JSON.stringify(counts)).digest("hex") });
    }
  }
  let local = null;
  if (!saved) flag("restore", "本机留存版本无法回读，请检查版本与图集。");
  else {
    const { catalog, pictured, skipped } = saved;
    const total = catalog.list().total;
    local = { date: catalog.date, total, pictured, unpriced: catalog.unknownPrices.length };
    if (skipped?.length) flag("rollback", "已避开异常版本，当前回读的是旧版。");
    if (catalog.date < day) flag("stale", "本机商品版本落后于指定业务日。");
    if (catalog.date > day) flag("newer", "留存版晚于检查日期，请按对应业务日复查。");
    if (total !== pictured) flag("missing", "本机展示缺图 " + (total - pictured) + " 项。");
    if (saved.missingOptions) flag("options", "另有 " + saved.missingOptions + " 个非默认规格缺图，请核对详情。");
    const ambiguous = catalog.variantSummary?.ambiguous;
    if (ambiguous) flag("variants", "有 " + ambiguous + " 组规格归属不明确，请核对商品与规格。");
    if (local.unpriced) {
      const rows = catalog.unknownPrices.map(({ code, name, spec, reason }) =>
        JSON.stringify([code, name, spec, reason])).sort();
      issues.push({ key: "price", message: "本机版本有 " + local.unpriced + " 个规格需核价。",
        fingerprint: createHash("sha256").update(JSON.stringify([catalog.unpricedDigest, rows])).digest("hex") });
    }
  }
  return { day, local, online, changed: night?.different ?? null, issues };
}

async function probe(script, option, day) {
  const python = process.platform === "win32"
    ? process.env.USERPROFILE + "/.cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe" : "python3";
  try {
    const { stdout } = await exec(python, ["-B", "-X", "utf8", script, option, day],
      { cwd: root, windowsHide: true, timeout: 600000 });
    return JSON.parse(stdout);
  } catch { return null; } // Never forward browser output or private paths.
}

export function canReport(day, saved) {
  return Boolean(saved && !saved.skipped?.length && saved.catalog.date === day
    && saved.catalog.unknownPrices.length);
}

export async function checkOwner(day, online = false, prices = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day))
      || new Date(day).toISOString().slice(0, 10) !== day) throw new Error("请指定有效业务日 YYYY-MM-DD。");
  const night = await probe("storefront/v2/check_night.py", "--business-day", day);
  const saved = await restoreSync().catch(() => null);
  const history = online && night && await probe("work/check_meituan_export.py", "--business-day", day);
  const gallery = online && night && await probe("work/read_meituan_gallery.py", "--compare-night", day);
  const report = summarize(day, { night, saved, history, gallery, online });
  if (prices && canReport(day, saved)) {
    const modules = process.env.USERPROFILE + "/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules";
    try { await writePriceReport(saved.catalog, modules); }
    catch { report.issues.push({ key: "excel", message: "价格表导出未完成，请检查本机表格运行环境。" }); }
  } else if (prices && saved?.catalog.unknownPrices.length) {
    report.issues.push({ key: "blocked", message: "日期不符或使用了回退版本，未导出旧价格表。" });
  }
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , day, ...options] = process.argv;
  if (options.some(o => !["--online", "--prices"].includes(o))) throw new Error("可选参数仅支持 --online、--prices");
  const report = await checkOwner(day, options.includes("--online"), options.includes("--prices"));
  console.log("宠速星 · 店主核对 " + day + (report.online ? "（含商家页）" : "（仅本机）"));
  const local = report.local;
  if (local) console.log("留存版 " + local.date + " · 有图 " + local.pictured + "/" + local.total);
  if (report.changed) console.log("日结对基准版的字段变化数", report.changed);
  for (const issue of report.issues) console.log("· " + issue.message);
  if (report.issues.length) process.exitCode = 2;
  else console.log("本次检查范围内未发现异常，不代表已发布。");
}
