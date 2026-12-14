// Portable rehearsal only: no real inventory, owner tools, configuration or persistence.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

const sourceRoot = fileURLToPath(new URL("../", import.meta.url));
const files = [
  "miniprogram/package.json", "miniprogram/sample.js", "miniprogram/need_guard.js",
  "v2/cloud_catalog.mjs", "v2/cloud_store.mjs", "v2/cloud_receive.mjs", "v2/shop_index.mjs",
  "v2/trial_ssh_probe.mjs", "v2/trial_private_receive.mjs",
  "v2/preview.mjs", "v2/needs.mjs", "v2/trial_smoke.mjs", "v2/home.html", "v2/catalog.html",
  "v2/needs.html", "v2/sheets.html", "v2/cart.js", "v2/ui.js", "v2/needs.js",
  "v2/tokens.css", "v2/ui.css", "v2/sign.webp"
];
const sha = data => createHash("sha256").update(data).digest("hex");
const dirs = ["miniprogram", "v2"];

async function readAsset(root, name) {
  const path = join(root, name);
  const info = await lstat(path);
  if (!info.isFile() || info.nlink !== 1 || !info.size || info.size > 2097152)
    throw new Error("演练文件异常：" + name);
  return readFile(path);
}

export async function verifyBundle(root, digest) {
  const expected = [...dirs, ...files, "SHA256SUMS"].sort();
  const actual = [];
  for (const dir of ["", ...dirs]) {
    for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
      const name = dir ? dir + "/" + entry.name : entry.name;
      if (dirs.includes(name) ? !entry.isDirectory() : !entry.isFile()) throw new Error("演练包结构异常");
      actual.push(name);
    }
  }
  if (JSON.stringify(actual.sort()) !== JSON.stringify(expected)) throw new Error("演练包文件与白名单不符");
  const manifest = await readAsset(root, "SHA256SUMS");
  if (sha(manifest) !== digest) throw new Error("演练清单已变化");
  const lines = [];
  for (const file of files) lines.push(sha(await readAsset(root, file)) + "  " + file);
  if (manifest.toString() !== lines.join("\n") + "\n") throw new Error("演练文件已变化");
}

export async function bundle() {
  const root = await mkdtemp(join(tmpdir(), "petstar-v2-trial-"));
  for (const dir of dirs) {
    if (!(await lstat(join(sourceRoot, dir))).isDirectory()) throw new Error("演练源目录异常");
    await mkdir(join(root, dir));
  }
  const lines = [];
  for (const file of files) {
    const data = await readAsset(sourceRoot, file);
    await writeFile(join(root, file), data, { flag: "wx", mode: 0o600 });
    lines.push(sha(data) + "  " + file);
  }
  const manifest = lines.join("\n") + "\n";
  const digest = sha(manifest);
  await writeFile(join(root, "SHA256SUMS"), manifest, { flag: "wx", mode: 0o600 });
  await verifyBundle(root, digest);
  await promisify(execFile)(process.execPath, ["v2/trial_smoke.mjs"], {
    cwd: root, timeout: 30000, windowsHide: true,
    env: process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}
  });
  await verifyBundle(root, digest);
  return { root, digest, files: files.length };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await bundle();
  console.log("合成包隔离验收通过，未上传。", result.files, "个文件\n", result.root, "\n", result.digest);
}
