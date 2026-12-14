import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { isDeepStrictEqual, promisify } from "node:util";
import { fileURLToPath, pathToFileURL } from "node:url";
import { restoreSync } from "./sync_versions.mjs";
import { inspectShared, candidatePrices, auditNight } from "./shared_night.mjs";
import { writePriceReport } from "./price_report.mjs";
import { projectSyncPayload } from "./data.mjs";
import { preparePrivateAudit } from "./sync_transfer.mjs";
import { auditCatalog, checkAuditManifest, checkImage } from "./cloud_catalog.mjs";

const exec = promisify(execFile);
const root = fileURLToPath(new URL("../../", import.meta.url));

function candidateSummary(shared) {
  const issues = [];
  const flag = (key, message) => issues.push({ key, message });
  let candidate = null;
  if (shared) {
    const messages = {
      missing: "未找到当日商城交接或结果，请核对原批次，不要重复导出。",
      pending: "商城核对尚未结束，请稍后复查；若长时间未结束，请检查进程。",
      failed: "商城核对失败，请检查原批次；无需重做日结。",
      invalid: "商城候选与交接记录不一致，请保留旧版并核查文件。"
    };
    if (messages[shared.status]) flag("shared", messages[shared.status]);
    else {
      candidate = { cards: shared.cards, checked: shared.status === "checked", unpriced: shared.counts.unpriced };
      if (shared.offers?.affected) {
        const { affected, differences, unknown } = shared.offers;
        const fields = { stock: "库存", price: "原价", discount: "折扣价", minimum: "起购数" };
        const parts = Object.entries(fields).flatMap(([key, label]) => [
          differences[key] ? label + "不同 " + differences[key] : "",
          unknown[key] ? label + "无法核实 " + unknown[key] : ""
        ]).filter(Boolean);
        flag("night-offers", "夜间原表与当时商家页有 " + affected + " 个规格需复核：" + parts.join("、") + "。");
      }
      if (!shared.source) {
        const missing = [];
        if (!shared.proof?.history) missing.push("同店下载历史");
        if (!shared.proof?.receipt) missing.push("提交回执");
        if (!shared.proof?.scope) missing.push("全店范围证明");
        flag("source", "商城候选未核实：" + missing.join("、") + "。保留原版，请勿重复导出。");
      }
      const labels = { missing: "缺图", retry: "图片待重试", galleryIssues: "图集异常",
        unpriced: "待核价", ambiguous: "规格不明确", membershipIssues: "规格归属变化" };
      for (const [field, label] of Object.entries(labels)) {
        const n = shared.counts[field];
        if (n) issues.push({ key: "candidate-" + field, message: "商城候选：" + label + " " + n + " 项。",
          fingerprint: field === "unpriced" ? shared.priceKey : undefined });
      }
      if (!candidate.checked && !issues.length) flag("review", "商城候选仍需核对，请保留旧版。");
    }
  }
  return { candidate, issues };
}

export function summarize(day, { saved, night, history, gallery, online, shared }) {
  const { candidate, issues } = candidateSummary(shared);
  const flag = (key, message) => issues.push({ key, message });
  let snapshot = null;
  if (!night || night.businessDay !== day) flag("night", "指定日结未完成或原表不匹配，请先核对日结。");
  else {
    const reported = candidate && !shared.source ? shared.proof : null;
    if (!night.download?.submissionMatched && reported?.receipt !== false)
      flag("receipt", "未确认任务回执，不能自动换版。");
    if (!night.download?.scopeConfirmed && reported?.scope !== false)
      flag("scope", "没有可核对的全店范围证明。");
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
    if (candidate && gallery?.comparison?.complete && gallery.night?.businessDay === day) {
      const scan = gallery.comparison.snapshot;
      if (scan?.status === "parents") flag("parents", "当前规格与候选的商品归属不一致，请核对换品。");
      else if (scan?.status !== "compared") flag("binding", "当前商品列表未能关联到同批日结和商城候选，请核对交接记录。");
      else {
        snapshot = scan;
        if (scan.categories) flag("catalog-paths", "当前店内分类与候选不同：" + scan.categories + " 个规格。");
      }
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
      issues.push({ key: "price", message: "留存版有 " + local.unpriced + " 个规格需核价。",
        fingerprint: createHash("sha256").update(JSON.stringify([catalog.unpricedDigest, rows])).digest("hex") });
    }
  }
  return { day, local, candidate, online, changed: night?.different ?? null, issues, snapshot };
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

export async function reportCandidate(day, options, write = writePriceReport) {
  const batch = await candidatePrices(day, options);
  if (batch.unknownPrices.length) {
    const modules = process.env.USERPROFILE + "/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules";
    await write(batch, modules);
  }
  return batch.unknownPrices.length;
}

export async function checkOwner(day, online = false, prices = false) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isFinite(Date.parse(day))
      || new Date(day).toISOString().slice(0, 10) !== day) throw new Error("请指定有效业务日 YYYY-MM-DD。");
  const night = await probe("storefront/v2/check_night.py", "--business-day", day);
  const saved = await restoreSync().catch(() => null);
  const history = online && night && await probe("work/check_meituan_export.py", "--business-day", day);
  const gallery = online && night && await probe("work/read_meituan_gallery.py", "--compare-night", day);
  const shared = day >= "2026-12-13" ? await inspectShared(day) : null;
  const report = summarize(day, { night, saved, history, gallery, online, shared });
  report.nightOffers = shared?.offers;
  if (prices && canReport(day, saved)) {
    const modules = process.env.USERPROFILE + "/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules";
    try { await writePriceReport(saved.catalog, modules); }
    catch { report.issues.push({ key: "excel", message: "价格表导出未完成，请检查本机表格运行环境。" }); }
  } else if (prices && saved?.catalog.unknownPrices.length) {
    report.issues.push({ key: "blocked", message: "日期不符或使用了回退版本，未导出旧价格表。" });
  }
  return report;
}

// Rebuild the private display in memory only. Never use this path to switch or send a batch.
export async function verifyNightImages(payload, day, cards, visible, project = projectSyncPayload) {
  const { catalog } = await project(payload, { fullGallery: true });
  if (catalog.date !== day || catalog.list().total !== cards || catalog.variantSummary.visible !== visible)
    throw Error("商品覆盖不一致");
  const { doc, image } = preparePrivateAudit(catalog);
  const files = checkAuditManifest(doc), view = auditCatalog(doc, image);
  if (doc.rows.length !== visible) throw Error("详情数量不一致");
  let bytes = 0, references = 0, pages = 0;
  for (const [key, limit] of files) {
    const data = image(key);
    checkImage(data, key, limit);
    bytes += data.length;
  }
  for (const row of doc.rows) {
    if (!isDeepStrictEqual(view.detail(row.id), catalog.detail(row.id))) throw Error("详情不一致");
    references += 1 + row.gallery.length;
  }
  let offset = 0;
  do {
    const query = { mode: "browse", offset };
    const page = catalog.list(query);
    if (!isDeepStrictEqual(view.list(query), page) || (page.nextOffset !== null && !(page.nextOffset > offset)))
      throw Error("列表不一致");
    pages++;
    offset = page.nextOffset;
  } while (offset !== null);
  return { pages, visible, references, files: files.size, bytes };
}

export function describeAudit(result) {
  const messages = {
    date: "业务日无效。", claim: "尚未找到本批次的导出记录，请核对计划运行时间。",
    matched: "已进入导出流程，尚无匹配记录。请先核对原任务，禁止重复提交。",
    ready: "下载任务已匹配，尚无原表交接记录。", ledger: "健康日结尚未生成或与交接记录不符。",
    workbook: "日结或原表复核未通过。", conflict: "本店任务、交接记录或规格数不一致。",
    changed: "检查期间批次变化，请稍后复查。", invalid: "记录格式或文件核验异常。",
    images: "候选商品或图集回读失败，请检查本机文件和读取权限，保留原版。",
    missing: "尚无商城候选结果。", pending: "商城核对仍在进行。", failed: "商城核对失败，请检查原批次。"
  };
  if (messages[result.stage]) return messages[result.stage];
  const yes = flag => flag ? "通过" : "未核实";
  const lines = [
    "本店唯一新增记录与日结原表一致 · 同店历史 " + yes(result.history) +
      " · 提交回执 " + yes(result.receipt) + " · 全店范围 " + yes(result.scope),
    result.products + " 个商品，" + result.specs + " 个规格，" + result.cards + " 张商品卡。"
  ];
  if (!result.offers) lines.push("本批未记录同批数值核对，不能追认。");
  if (result.images) {
    const { pages, visible, references, files, bytes } = result.images;
    lines.push("本机图集回读通过：" + pages + " 页、" + visible + " 个规格详情、" + references +
      " 处图片引用，去重后 " + files + " 个文件（" + (bytes / 1048576).toFixed(1) + " MiB）。");
  }
  if (result.offers?.affected === 0) lines.push("库存、原价、折扣价、起购数均一致。");
  const { issues } = candidateSummary({ ...result, status: result.stage, source: result.history && result.receipt && result.scope });
  for (const issue of issues) {
    if (issue.key === "night-offers" || issue.key.startsWith("candidate-")) lines.push(issue.message);
  }
  lines.push(result.stage === "checked" ? "同批核对通过，不代表已发布。" : "本批待核，保留原版。");
  return lines.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , day, ...options] = process.argv;
  if (options[0] === "--night-audit" && (options.length === 1 || (options.length === 2 && options[1] === "--verify-images"))) {
    const result = await auditNight(day, d => probe("storefront/v2/check_night.py", "--business-day", d),
      root, options.length === 2 ? verifyNightImages : null);
    console.log("夜间验收（仅本机只读）" + (result.stage === "date" ? "" : " · " + day));
    console.log(describeAudit(result));
    if (result.stage !== "checked") process.exitCode = 2;
  } else if (options.length === 1 && options[0] === "--candidate-prices") {
    try {
      const count = await reportCandidate(day);
      console.log("当日候选待核价规格：" + count);
    } catch {
      console.error("当日候选来源、清单回读或导出失败，请核对本批记录；未改用留存版。");
      process.exitCode = 1;
    }
  } else {
    if (options.some(o => !["--online", "--prices"].includes(o))) throw new Error("使用 --online、--prices，或单独使用 --candidate-prices、--night-audit");
    const report = await checkOwner(day, options.includes("--online"), options.includes("--prices"));
    console.log("宠速星 · 店主核对 " + day + (report.online ? "（含商家页）" : "（仅本机）"));
    const local = report.local;
    if (local) console.log("留存版 " + local.date + " · 有图 " + local.pictured + "/" + local.total);
    if (report.changed) console.log("日结对基准版的字段变化数", report.changed);
    if (report.nightOffers?.affected === 0) console.log("夜间原表与当时商家页：库存、原价、折扣价、起购数均一致。");
    if (report.snapshot) {
      const { products, specs, affected, differences, unknown } = report.snapshot;
      console.log("商家页与日结原表、候选归属对应：" + products + " 个商品，" + specs + " 个规格。");
      console.log("当前值与日结时不同或无法核实：" + affected + " 个规格（不代表漏同步，不作为提交回执或范围证明）。");
      for (const [key, label] of Object.entries({stock:"库存", price:"原价", discount:"折扣价", minimum:"起购数"}))
        console.log(label + "：不同 " + (differences[key] ?? 0) + "，无法核实 " + (unknown[key] ?? 0));
    }
    for (const issue of report.issues) console.log("· " + issue.message);
    if (report.issues.length) process.exitCode = 2;
    else console.log("本次检查范围内未发现异常，不代表已发布。");
  }
}
