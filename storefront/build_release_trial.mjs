import { mkdtemp, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { buildPublicPage, buildReviewedPreview } from "./public_release_rehearsal.mjs";
import { RELEASE_VERSION, RUNTIME_FILES, readTrialFile, requireTrialDirectory, sha256 } from "./run_release_trial.mjs";
import { normalizeReleaseTrialOrigin } from "./survey_preview.mjs";

export async function assembleReleaseTrial(outputRoot, baseBytes, { reviewSnapshots = [], origin = "https://storefront.test" } = {}) {
  const releaseOrigin = normalizeReleaseTrialOrigin(origin);
  const root = await requireTrialDirectory(outputRoot);
  if (!Buffer.isBuffer(baseBytes) || !Array.isArray(reviewSnapshots)) throw new Error("本地快照输入无效。");

  let page;
  try {
    page = reviewSnapshots.length ? await buildReviewedPreview(baseBytes, ...reviewSnapshots)
      : await buildPublicPage(JSON.parse(baseBytes.toString("utf8")));
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error("基础商品快照不是有效 JSON。");
    throw error;
  }

  const runtime = await Promise.all(RUNTIME_FILES.map(async name =>
    [name, await readTrialFile(fileURLToPath(new URL(name, import.meta.url)))]));
  const payload = [["catalog.html", page.bytes], ...runtime];
  const manifest = {
    version: RELEASE_VERSION,
    origin: releaseOrigin,
    files: Object.fromEntries(payload.map(([name, bytes]) => [name, sha256(bytes)])),
  };

  const directory = await mkdtemp(join(root, "release_trial-"));
  // Write the manifest last; a partial build is not runnable. Never replace or clean up existing output.
  for (const [name, bytes] of [...payload, ["release.json", `${JSON.stringify(manifest, null, 2)}\n`]]) {
    await writeFile(join(directory, name), bytes, { flag: "wx", mode: 0o600 });
  }
  return { directory, manifest };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [base, ...reviews] = process.argv.slice(2);
    if (!base) throw new Error("用法：node storefront/build_release_trial.mjs <基础快照 JSON> [已审批快照 JSON ...]");
    const outputRoot = fileURLToPath(new URL("../outputs/customer_storefront_preview", import.meta.url));
    const [baseBytes, ...reviewBytes] = await Promise.all([base, ...reviews].map(path => readTrialFile(resolve(path))));
    const reviewSnapshots = reviewBytes.map(bytes => {
      try { return JSON.parse(bytes.toString("utf8")); }
      catch { throw new Error("已审批快照不是有效 JSON。"); }
    });
    const { directory } = await assembleReleaseTrial(outputRoot, baseBytes, { reviewSnapshots });
    process.stdout.write(`${JSON.stringify({ directory })}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
