// Private owner and daily jobs only. No ledger, publishing or raw merchant output.
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { projectSyncPayload } from "./data.mjs";
import { verifyCatalog } from "./sync_versions.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const base = join(root, "outputs/customer_storefront_preview");
const hash = data => createHash("sha256").update(data).digest("hex");
const valid = key => typeof key === "string" && /^[a-f0-9]{64}$/.test(key);
const run = promisify(execFile);
const options = { windowsHide: true, timeout: 600000, maxBuffer: 8 * 1024 * 1024 };
const exclusive = { flag: "wx", mode: 0o600 };

async function download(key, day) {
  const { stdout } = await run(process.execPath,
    [join(root, "work/meituan_inventory_export.mjs"), "--storefront-request", key, day], options);
  process.stdout.write("export-finished\n");
  return JSON.parse(stdout);
}

async function compare(day, task, prior) {
  const python = process.env.PETSTAR_STOREFRONT_PYTHON ||
    join(process.env.USERPROFILE, ".cache/codex-runtimes/codex-primary-runtime/dependencies/python/python.exe");
  const job = run(python, ["-B", "-X", "utf8", join(root, "storefront/v2/trial_sync.py"), day, "--owner"], options);
  job.child.stdin.on("error", () => {}); // Early exit is checked through exit status and JSON.
  job.child.stdin.end(JSON.stringify({ ...task, prior }));
  return JSON.parse((await job).stdout);
}

async function priorImages(dir) {
  let pointer;
  try { pointer = JSON.parse(await readFile(join(dir, "owner_cache.json"), "utf8")); }
  catch (e) { if (e.code === "ENOENT") return null; throw e; }
  if (!valid(pointer.key)) throw new Error("invalid cache key");
  const saved = await readFile(join(dir, "owner_sync_" + pointer.key, "candidate.json"));
  if (hash(saved) !== pointer.digest) throw new Error("changed cache");
  const { galleryCache, skuParents } = JSON.parse(saved);
  return { galleryCache, skuParents };
}

async function point(dir, name, value) {
  const pending = join(dir, randomUUID() + ".pending");
  await writeFile(pending, JSON.stringify(value), exclusive);
  await rename(pending, join(dir, name));
}

export async function dailySync({ dir = base, now = Date.now(), ...deps } = {}) {
  const day = new Date(now + 8 * 3600000).toISOString().slice(0, 10);
  const key = hash("petstar:storefront:daily:v1:" + day);
  const result = await synchronize(key, { ...deps, dir, expectedDay: day });
  if (result.status !== "duplicate") return result;
  // Never turn a missing receipt or an aborted process into a fresh submission.
  const prior = JSON.parse(await readFile(join(dir, "owner_sync_" + key, "result.json")));
  if (prior.day !== day || !["checked","review","failed"].includes(prior.status))
    throw new Error("missing daily result");
  return { ...prior, reused: true };
}

export async function synchronize(key, { dir = base, submit = download, read = compare, expectedDay,
  project = projectSyncPayload, verify = verifyCatalog } = {}) {
  if (!valid(key)) throw new Error("invalid request");
  const folder = join(dir, "owner_sync_" + key);
  try { await mkdir(folder, { mode: 0o700 }); }
  catch (e) { if (e.code === "EEXIST") return { status: "duplicate" }; throw e; }
  const at = Date.now(), day = new Date(at + 8 * 3600000).toISOString().slice(0, 10);
  let reason = "本机图片缓存校验失败";
  let result;
  try {
    if (expectedDay && day !== expectedDay) throw new Error("day changed");
    const prior = await priorImages(dir);
    await writeFile(join(folder, "request.json"), JSON.stringify({ key, day, at }), exclusive);
    reason = "未取得唯一导出回执";
    const task = await submit(key, day);
    const e = task.catalogEvidence;
    if (!valid(e?.task_fingerprint) || e.submission_fingerprint !== e.task_fingerprint ||
        e.same_store !== true || e.single_new !== true || !["unknown", "all_products"].includes(e.scope))
      throw new Error("unbound download");
    reason = "下载历史或全店商品核对失败";
    const { report: r, preview } = await read(day, task, prior);
    if (r.day !== day || r.historyMatched !== true || r.submissionMatched !== true ||
        r.comparison.complete !== true || r.coverageVerified !== true || r.offers?.affected !== 0 ||
        !Number.isSafeInteger(r.products) || r.products < 1 || !Number.isSafeInteger(r.specs) || r.specs < r.products ||
        [e.page_products, e.dialog_products].some(n => n != null && n !== r.products) ||
        preview?.snapshot.date !== day || preview.chain || Object.keys(preview.skuParents).length !== r.specs ||
        new Set(Object.values(preview.skuParents)).size !== r.products)
      throw new Error("incomplete");
    reason = "本机商品或图片回读失败";
    const path = join(folder, "candidate.json"), bytes = Buffer.from(JSON.stringify(preview));
    await writeFile(path, bytes, exclusive);
    const saved = await readFile(path);
    if (!saved.equals(bytes)) throw new Error("changed preview");
    const { catalog } = await project(JSON.parse(saved), { fullGallery: true });
    const { pictured, missingOptions } = verify(catalog);
    const cards = catalog.list().total, missing = cards - pictured + missingOptions;
    const unpriced = catalog.unknownPrices.length, ambiguous = catalog.variantSummary.ambiguous;
    const galleryIssues = Object.values(r.comparison.galleryIssues).reduce((n, count) => n + count, 0) + r.galleries.retry;
    const { membershipIssues, products, specs, scopeConfirmed } = r;
    const issues = [missing, unpriced, ambiguous, galleryIssues, membershipIssues];
    if (!Number.isSafeInteger(cards) || !cards || issues.some(n => !Number.isSafeInteger(n) || n < 0))
      throw new Error("invalid counts");
    const pointer = { key, day, digest: hash(saved) };
    const status = issues.some(Boolean) ? "review" : "checked";
    result = { status, day, cards, products, specs, missing, unpriced, ambiguous, galleryIssues,
      membershipIssues, scopeConfirmed, coverageVerified: true, digest: pointer.digest };
    // Reuse display images even on partial image refreshes. Never advance the checked
    // candidate on review or let a changed parent become trusted by repeated runs.
    if (!membershipIssues && !ambiguous) await point(dir, "owner_cache.json", pointer);
    if (status === "checked") await point(dir, "owner_checked.json", pointer);
  } catch (error) {
    const stage = error.stderr?.match(/试算停止：\w+ \(\w+:\d+\)/u)?.[0];
    result = { status: "failed", day, reason, stage };
  }
  await writeFile(join(folder, "result.json"), JSON.stringify(result), exclusive);
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const key = process.argv[2];
  if (key === "--daily" && process.argv.length === 3) {
    process.stdout.write(JSON.stringify(await dailySync()));
  } else {
    if (!valid(key)) throw new Error("invalid key");
    const claim = JSON.parse(await readFile(join(root, "agent/state/storefront_request_" + key + ".json")));
    if (!valid(claim.owner) || !Number.isSafeInteger(claim.at) || claim.at > Date.now() || Date.now() - claim.at > 600000)
      throw new Error("invalid claim");
    process.stdout.write(JSON.stringify(await synchronize(key)));
  }
}
