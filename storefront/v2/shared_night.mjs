// Private local candidate only. No ledger transaction, publication or new export.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, promisify } from "node:util";
import { projectSyncPayload } from "./data.mjs";
import { restoreSync, verifyCatalog } from "./sync_versions.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const hash = bytes => createHash("sha256").update(bytes).digest("hex");

async function load(day, sha) {
  const python = process.env.PETSTAR_STOREFRONT_PYTHON ||
    join(process.env.USERPROFILE, ".cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe");
  const script = fileURLToPath(new URL("trial_sync.py", import.meta.url));
  const { stdout } = await promisify(execFile)(python, ["-B", "-X", "utf8", script, day, "--shared", sha],
    { windowsHide: true, timeout: 600000, maxBuffer: 4 * 1024 * 1024 });
  return JSON.parse(stdout);
}

async function localBytes(path, limit) {
  const info = await lstat(path);
  if (!info.isFile() || info.size > limit) throw new Error("交接文件异常");
  return readFile(path);
}

async function handoff(day, base) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || new Date(day).toISOString().slice(0, 10) !== day)
    throw new Error("业务日错误");
  const marker = join(base, "agent/state/night_export_" + day + ".ready.json");
  const raw = await localBytes(marker, 8192);
  const { batch_date, sha256, version } = JSON.parse(raw);
  if (version !== 1 || batch_date !== day || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error("交接记录无效");
  const parent = join(base, "outputs/customer_storefront_preview");
  const folder = join(parent, "shared_night_" + day + "_" + sha256);
  if (!(await lstat(parent)).isDirectory()) throw new Error("私有目录异常");
  return { marker, raw, folder, sha256 };
}

// Only aggregate counts travel across the Python boundary. A SKU may differ in several fields.
function validOffers(value, specs) {
  if (!Number.isSafeInteger(specs) || specs < 1 || !value || !Number.isSafeInteger(value.affected)
      || value.affected < 0 || value.affected > specs ||
      Object.keys(value).sort().join(",") !== "affected,differences,unknown") return false;
  const fields = ["stock", "price", "discount", "minimum"];
  for (const counts of [value.differences, value.unknown]) {
    if (!counts || typeof counts !== "object" || Array.isArray(counts) ||
        !Object.entries(counts).every(([key, count]) => fields.includes(key) && Number.isSafeInteger(count)
          && count >= 0 && count <= value.affected)) return false;
  }
  const totals = fields.map(key => (value.differences[key] ?? 0) + (value.unknown[key] ?? 0));
  return Math.max(...totals) <= value.affected && totals.reduce((a,b) => a+b, 0) >= value.affected;
}

// Read only the nominated batch. No browser, recovery, side effects or source text.
export async function inspectShared(day, base = root) {
  try {
    const { marker, raw, folder, sha256 } = await handoff(day, base);
    const evidence = JSON.parse(raw);
    if (!(await lstat(folder)).isDirectory()) return { status: "invalid" };
    try {
      await lstat(join(folder, "running.pending"));
      return { status: "pending" };
    } catch (err) { if (err.code !== "ENOENT") throw err; }
    const bytes = await localBytes(join(folder, "result.json"), 8192);
    const r = JSON.parse(bytes);
    if (r.day !== day || r.sha256 !== sha256 || r.published !== false) return { status: "invalid" };
    if (r.status === "failed") return { status: "failed" };
    const counts = { missing: r.missing, retry: r.galleries?.retry, galleryIssues: r.galleryIssues,
      unpriced: r.unpriced, ambiguous: r.ambiguous, membershipIssues: r.membershipIssues };
    if (!["checked", "review"].includes(r.status) ||
        !Object.values(counts).every(n => Number.isSafeInteger(n) && n >= 0) ||
        ![r.cards, r.visible, r.specs, r.products].every(n => Number.isSafeInteger(n) && n > 0) ||
        r.cards > r.visible || r.visible > r.specs || r.products > r.specs ||
        ![r.historyMatched, r.scopeConfirmed, r.submissionMatched].every(flag => typeof flag === "boolean"))
      return { status: "invalid" };
    const candidate = await localBytes(join(folder, "candidate.json"), 4194304);
    const preview = JSON.parse(candidate);
    if (hash(candidate) !== r.candidateHash || preview.chain || preview.snapshot?.date !== day ||
        Object.keys(preview.skuParents ?? {}).length !== r.specs ||
        !(await localBytes(marker, 8192)).equals(raw) ||
        !(await localBytes(join(folder, "result.json"), 8192)).equals(bytes)) return { status: "invalid" };
    const proof = {
      history: r.historyMatched && evidence.same_store === true && evidence.single_new === true &&
        /^[a-f0-9]{64}$/.test(evidence.task_fingerprint),
      receipt: r.submissionMatched && evidence.submission_fingerprint === evidence.task_fingerprint,
      scope: r.scopeConfirmed && evidence.scope === "all_products" &&
        evidence.page_products === r.products && evidence.dialog_products === r.products
    };
    const source = proof.history && proof.receipt && proof.scope;
    // Older review records remain readable but cannot stand in for a fresh comparison.
    if (r.offers !== undefined && !validOffers(r.offers, r.specs)) return { status: "invalid" };
    if (r.status === "checked" && (!source || r.offers?.affected !== 0 || Object.values(counts).some(Boolean)))
      return { status: "invalid" };
    return { status: r.status, source, proof, counts, offers: r.offers, products: r.products, specs: r.specs,
      cards: r.cards, evidenceKey: hash(raw), resultKey: hash(bytes),
      priceKey: /^[a-f0-9]{64}$/.test(r.priceKey) ? r.priceKey : undefined };
  } catch (e) { return { status: e.code === "ENOENT" ? "missing" : "invalid" }; }
}

// Owner diagnostics only: do not make the independent worker wait for ledger success.
export async function auditNight(day, checkWorkbook, base = root, verifyImages = null) {
  if (!/^\d{4}-\d\d-\d\d$/.test(day) || !Number.isFinite(Date.parse(day)) ||
      new Date(day).toISOString().slice(0, 10) !== day) return { stage: "date" };
  const state = join(base, "agent/state");
  const files = ["claim", "matched", "ready"].map(k => join(state, "night_export_" + day + "." + k + ".json"));
  files.push(join(state, "last_healthy_night.json"));
  const stages = ["claim", "matched", "ready", "ledger"];
  const read = i => localBytes(files[i], i === 3 ? 4194304 : 8192);
  const raw = [];
  let stage = "claim";
  try {
    for (const i of files.keys()) {
      stage = stages[i];
      raw.push(await read(i));
    }
    const [claim, match, ready, ledger] = raw.map(b => JSON.parse(b.toString("utf8").replace(/^\uFEFF/, "")));
    const taskTime = /^\d{4}\.\d\d\.\d\d \d\d:\d\d:\d\d$/.test(ready.task_time)
      ? Date.parse(ready.task_time.replaceAll(".", "-").replace(" ", "T") + "+08:00") : NaN;
    if (claim.day !== day || !Number.isSafeInteger(claim.started) || claim.started <= 0 ||
        !Number.isFinite(Date.parse(ready.completed_at)) || Date.parse(ready.completed_at) < claim.started ||
        !Number.isFinite(taskTime) || taskTime < claim.started - 5000 || taskTime > Date.parse(ready.completed_at) + 5000 ||
        match.day !== day || ready.batch_date !== day || ready.version !== 1 || ready.same_store !== true ||
        ready.single_new !== true || !/^[a-f0-9]{64}$/.test(ready.task_fingerprint) ||
        (ready.submission_fingerprint !== null && ready.submission_fingerprint !== ready.task_fingerprint) ||
        !["version", "task_fingerprint", "submission_fingerprint", "same_store", "single_new", "task_time",
          "page_products", "dialog_products", "scope"].every(k => Object.hasOwn(ready, k) && match.evidence?.[k] === ready[k]))
      return { stage: "conflict" };
    if (ledger.date !== day || !isDeepStrictEqual(ledger.inventory_sync?.catalog_evidence, ready))
      return { stage: "ledger" };
    const night = await checkWorkbook(day);
    if (night?.businessDay !== day || !night.download?.recorded) return { stage: "workbook" };
    const shared = await inspectShared(day, base);
    let images;
    if (verifyImages && shared.proof && shared.evidenceKey === hash(raw[2]) && shared.specs === night.specs) {
      try {
        const { folder } = await handoff(day, base);
        const result = await localBytes(join(folder, "result.json"), 8192);
        const candidate = await localBytes(join(folder, "candidate.json"), 4194304);
        if (hash(result) !== shared.resultKey || hash(candidate) !== JSON.parse(result).candidateHash)
          return { stage: "changed" };
        images = await verifyImages(JSON.parse(candidate), day, shared.cards, JSON.parse(result).visible);
        const after = await inspectShared(day, base);
        if (after.resultKey !== shared.resultKey || after.evidenceKey !== shared.evidenceKey)
          return { stage: "changed" };
      } catch { return { stage: "images" }; }
    }
    for (const i of files.keys()) {
      if (!(await read(i)).equals(raw[i])) return { stage: "changed" };
    }
    if (!shared.proof) return { stage: shared.status };
    if (shared.evidenceKey !== hash(raw[2]) || shared.specs !== night.specs) return { stage: "conflict" };
    const history = shared.proof.history;
    const receipt = shared.proof.receipt && night.download.submissionMatched === true;
    const scope = shared.proof.scope && night.download.scopeConfirmed === true;
    const passed = shared.status === "checked" && receipt && scope;
    return { stage: passed ? "checked" : "review", history, receipt, scope, products: shared.products,
      specs: shared.specs, cards: shared.cards, offers: shared.offers, counts: shared.counts, images };
  } catch (e) {
    return { stage: e.code === "ENOENT" ? stage : "invalid" };
  }
}

// Private owner action only. A price exception can block switching the shop;
// it must not also prevent the owner from finding the affected rows.
export async function candidatePrices(day, { base = root, project = projectSyncPayload } = {}) {
  const shared = await inspectShared(day, base);
  if (!shared.source || !shared.counts) throw Error("当日商城来源未核实，不能导出候选清单。");
  if (!shared.counts.unpriced) return { date: day, unknownPrices: [] };
  const { marker, raw, folder, sha256 } = await handoff(day, base);
  const resultPath = join(folder, "result.json");
  const before = await localBytes(resultPath, 8192);
  const result = JSON.parse(before);
  const bytes = await localBytes(join(folder, "candidate.json"), 4194304);
  if (hash(raw) !== shared.evidenceKey || hash(before) !== shared.resultKey ||
      result.day !== day || result.sha256 !== sha256 || result.status !== "review" ||
      hash(bytes) !== result.candidateHash || result.unpriced !== shared.counts.unpriced ||
      result.priceKey !== shared.priceKey) throw Error("核价批次已变，请重新核对。");
  const { catalog } = await project(JSON.parse(bytes), { fullGallery: true });
  if (catalog.date !== day || catalog.unknownPrices.length !== result.unpriced ||
      (result.priceKey && catalog.unpricedDigest !== result.priceKey) ||
      !(await localBytes(marker, 8192)).equals(raw) || !(await localBytes(resultPath, 8192)).equals(before) ||
      hash(await localBytes(join(folder, "candidate.json"), 4194304)) !== result.candidateHash)
    throw Error("待核商品回读不一致，未导出。");
  return { date: day, unknownPrices: catalog.unknownPrices };
}

// Isolated rehearsal only. Never create a delivery chain or replace the retained version.
export async function trialSwitch(day, saved, { base = root, project = projectSyncPayload } = {}) {
  try {
    if (saved.skipped.length || saved.catalog.date >= day) return saved;
    const checked = await inspectShared(day, base);
    if (checked.status !== "checked") return saved;
    const { marker, raw, folder, sha256 } = await handoff(day, base);
    const evidence = JSON.parse(raw);
    if (evidence.same_store !== true || evidence.single_new !== true || evidence.scope !== "all_products"
        || !/^[a-f0-9]{64}$/.test(evidence.task_fingerprint)
        || evidence.submission_fingerprint !== evidence.task_fingerprint) return saved;
    if (!(await lstat(folder)).isDirectory()) return saved;
    const resultBytes = await localBytes(join(folder, "result.json"), 8192);
    if (hash(raw) !== checked.evidenceKey || hash(resultBytes) !== checked.resultKey) return saved;
    const result = JSON.parse(resultBytes);
    if (result.day !== day || result.sha256 !== sha256 || result.status !== "checked"
        || result.historyMatched !== true || result.scopeConfirmed !== true || result.submissionMatched !== true
        || result.galleries?.retry !== 0 || result.galleryIssues !== 0 || result.membershipIssues !== 0
        || !Number.isSafeInteger(result.products) || result.products < 1
        || result.products !== evidence.page_products || result.products !== evidence.dialog_products) return saved;
    const bytes = await localBytes(join(folder, "candidate.json"), 4194304);
    if (hash(bytes) !== result.candidateHash) return saved;
    const preview = JSON.parse(bytes);
    if (preview.chain || preview.snapshot.date !== day || Object.keys(preview.skuParents).length !== result.specs)
      return saved;
    const { catalog } = await project(preview, { fullGallery: true });
    const counts = verifyCatalog(catalog);
    if (catalog.date !== day || catalog.variantSummary.visible !== result.visible || catalog.variantSummary.ambiguous
        || catalog.unknownPrices.length || counts.pictured !== catalog.list().total || counts.missingOptions
        || result.cards !== counts.pictured || !(await localBytes(marker, 8192)).equals(raw)
        || !(await localBytes(join(folder, "result.json"), 8192)).equals(resultBytes)
        || hash(await localBytes(join(folder, "candidate.json"), 4194304)) !== result.candidateHash) return saved;
    return { catalog, ...counts, skipped: [] };
  } catch {
    return saved;
  }
}

export async function consume(day, { base = root, read = load, project = projectSyncPayload } = {}) {
  const { marker, raw, folder, sha256 } = await handoff(day, base);
  try { await mkdir(folder); } catch (e) { if (e.code !== "EEXIST") throw e; }
  if (!(await lstat(folder)).isDirectory()) throw new Error("候选目录异常");
  const result = join(folder, "result.json"), candidate = join(folder, "candidate.json");
  const running = join(folder, "running.pending");
  const previous = await localBytes(result, 8192).catch(e => {
    if (e.code !== "ENOENT") throw e;
  });
  if (previous) {
    const prior = JSON.parse(previous);
    if (prior.day !== day || prior.sha256 !== sha256) throw new Error("历史记录错位");
    if (!["failed", "review", "checked"].includes(prior.status)) throw new Error("交接状态异常");
    if (prior.status !== "failed") {
      if (hash(await localBytes(candidate, 4194304)) !== prior.candidateHash) throw new Error("候选已变化");
      return prior;
    }
  }
  let handle;
  try { handle = await open(running, "wx", 0o600); }
  catch (e) { if (e.code === "EEXIST") return { status: "locked" }; throw e; }
  let phase = "source", summary;
  const batch = { day, sha256, published: false };
  try {
    const { report, preview } = await read(day, sha256);
    phase = "comparison";
    if (report.day !== day || report.comparison.complete !== true || preview?.snapshot.date !== day || preview.chain)
      throw new Error("未完整核对");
    phase = "readback";
    const bytes = Buffer.from(JSON.stringify(preview));
    const pending = join(folder, randomUUID() + ".pending");
    await writeFile(pending, bytes, { flag: "wx", mode: 0o600 });
    const saved = await localBytes(pending, 4194304);
    if (!saved.equals(bytes)) throw new Error("写入不完整");
    const { catalog } = await project(JSON.parse(saved), { fullGallery: true });
    const { pictured, missingOptions } = verifyCatalog(catalog);
    const cards = catalog.list().total, missing = cards - pictured + missingOptions;
    const unpriced = catalog.unknownPrices.length;
    const { historyMatched, submissionMatched, scopeConfirmed } = report;
    const ambiguous = catalog.variantSummary.ambiguous;
    const galleryIssues = Object.values(report.comparison.galleryIssues).reduce((n, count) => n + count, 0);
    const { galleries, membershipIssues, offers } = report;
    if (!validOffers(offers, report.specs)) throw new Error("缺少完整的同步数值核对");
    const review = missing || unpriced || ambiguous || galleryIssues || galleries?.retry !== 0 || membershipIssues !== 0 ||
      offers.affected !== 0 || !historyMatched || !submissionMatched || !scopeConfirmed;
    phase = "handoff";
    if (!(await localBytes(marker, 8192)).equals(raw)) throw new Error("交接已变化");
    await rename(pending, candidate);
    summary = { ...batch, status: review ? "review" : "checked", candidateHash: hash(saved),
      cards, visible: catalog.variantSummary.visible, missing, unpriced, products: report.products,
      specs: report.specs, historyMatched, submissionMatched, scopeConfirmed, ambiguous, galleryIssues, galleries,
      membershipIssues, offers, priceKey: unpriced ? catalog.unpricedDigest : undefined };
  } catch {
    summary = { ...batch, status: "failed", phase };
  }
  try { await handle.writeFile(JSON.stringify(summary)); } finally { await handle.close(); }
  await rename(running, result);
  return summary;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    if (process.argv[2] === "--trial-switch") {
      const saved = await restoreSync();
      const choice = await trialSwitch(process.argv[3], saved);
      console.log(choice === saved ? "保留原版" : "本机试选新版", choice.catalog.date, "未发布");
      process.exitCode = choice === saved ? 2 : 0;
    } else {
      const { status } = await consume(process.argv[2]);
      console.log(status);
      process.exitCode = status === "checked" ? 0 : status === "review" ? 2 : 1;
    }
  } catch {
    console.error("本机商城交接未完成，请检查原表、交接记录与私有目录。");
    process.exitCode = 1;
  }
}
