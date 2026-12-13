import { createHash } from "node:crypto";
import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const RELEASE_VERSION = 1;
export const RUNTIME_FILES = Object.freeze([
  "survey_preview.mjs", "home.html", "survey.html", "survey.css", "tokens.css", "survey.js", "run_release_trial.mjs",
]);
const payloadFiles = ["catalog.html", ...RUNTIME_FILES];
const manifestName = "release.json";
const sameNames = (actual, expected) => actual.length === expected.length && expected.every(name => actual.includes(name));
export const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

export async function requireTrialDirectory(directory) {
  const absolute = resolve(directory);
  if (!(await lstat(absolute)).isDirectory() || await realpath(absolute) !== absolute) {
    throw new Error("发布试验需要真实目录，不接受链接或重定向路径。");
  }
  return absolute;
}

export async function readTrialFile(path) {
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || await realpath(path) !== path) {
    throw new Error("发布试验只读取常规文件，不接受链接或重定向路径。");
  }
  return readFile(path);
}

export async function loadVerifiedReleaseTrial(directory) {
  const root = await requireTrialDirectory(directory);
  if (!sameNames(await readdir(root), [...payloadFiles, manifestName])) {
    throw new Error("发布试验包含缺失或额外文件，未启动。");
  }
  const manifestBytes = await readTrialFile(join(root, manifestName));
  let manifest;
  try { manifest = JSON.parse(manifestBytes.toString("utf8")); }
  catch { throw new Error("发布试验清单不是有效 JSON，未启动。"); }
  if (!manifest || !sameNames(Object.keys(manifest), ["version", "origin", "files"])
    || manifest.version !== RELEASE_VERSION || typeof manifest.origin !== "string" || !manifest.files
    || !sameNames(Object.keys(manifest.files), payloadFiles)) {
    throw new Error("发布试验清单版本或文件清单无效，未启动。");
  }

  const payload = Object.fromEntries(await Promise.all(payloadFiles.map(async name => {
    const bytes = await readTrialFile(join(root, name));
    if (sha256(bytes) !== manifest.files[name]) throw new Error(`发布试验包文件摘要不符：${name}。`);
    return [name, bytes];
  })));

  // Only run packages built in a trusted local workspace. Hashes detect mismatches, not provenance.
  // Node loads this module and its sibling assets from disk, so do not edit the package during startup.
  const previewModule = pathToFileURL(join(root, "survey_preview.mjs"));
  previewModule.searchParams.set("sha256", manifest.files["survey_preview.mjs"]);
  const { normalizeReleaseTrialOrigin, startSurveyPreview } = await import(previewModule.href);
  const origin = normalizeReleaseTrialOrigin(manifest.origin);
  if (origin !== manifest.origin) throw new Error("发布试验清单中的来源不是规范形式，未启动。");
  return { catalogBytes: payload["catalog.html"], origin, startSurveyPreview };
}

export async function startPackagedReleaseTrial(directory, port = 0) {
  const { catalogBytes, origin, startSurveyPreview } = await loadVerifiedReleaseTrial(directory);
  const preview = await startSurveyPreview(catalogBytes, port, { releaseTrialOrigin: origin });
  return { ...preview, origin };
}

const scriptPath = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === scriptPath) {
  try {
    const args = process.argv.slice(2);
    const implicitDirectory = !args.length || (args.length === 1 && /^\d+$/u.test(args[0]));
    const [directory, port = "0", ...extra] = implicitDirectory ? [dirname(scriptPath), ...args] : args;
    if (!directory || extra.length || !/^\d{1,5}$/u.test(port)) {
      throw new Error("用法：node storefront/run_release_trial.mjs <包目录> [端口]，或在包内运行 node run_release_trial.mjs [端口]");
    }
    const { url, origin } = await startPackagedReleaseTrial(directory, Number(port));
    process.stdout.write(`仅本机合成试填（退出清空）：${url}；Host/Origin 校验来源：${origin}（不提供 HTTPS 服务）。\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
