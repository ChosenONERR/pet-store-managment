// Run in memory over SSH only. The approved private audit is never promoted.
import { createHash } from "node:crypto";
import { readFile, lstat } from "node:fs/promises";
import assert from "node:assert/strict";

const root = "/tmp/petstar-private-EqPD3M0R";
const hash = data => createHash("sha256").update(data).digest("hex");
async function check(path, kind, limit = 8388608) {
  const info = await lstat(path);
  assert.equal(info.uid, process.getuid());
  if (kind === "directory") return assert(info.isDirectory() && (info.mode & 0o777) === 0o700);
  // Only the hash-pinned runtime may inherit ordinary source permissions.
  if (kind !== "runtime") assert.equal(info.mode & 0o777, 0o600);
  assert(info.isFile() && info.nlink === 1 && info.size <= limit);
  return readFile(path);
}

async function serve() {
  for (const part of ["", "/v2", "/miniprogram"]) await check(root + part, "directory");
  const sums = await check(root + "/SHA256SUMS", "runtime");
  assert.equal(hash(sums), "c447013982268b597cd3c16b5af2265adadbf4a7adb2e3b5ad991583dd604e66");
  for (const line of sums.toString().trimEnd().split("\n")) {
    const [digest, name] = line.split("  ");
    assert.equal(hash(await check(root + "/" + name, "runtime")), digest);
  }
  const { dailyPin } = await import(root + "/v2/trial_private_receive.mjs");
  const { auditCatalog, checkAuditManifest } = await import(root + "/v2/cloud_catalog.mjs");
  const { startStorefrontV2 } = await import(root + "/v2/preview.mjs");
  const bytes = await check(root + "/" + dailyPin + ".json");
  assert.equal(hash(bytes), dailyPin);
  const doc = JSON.parse(bytes);
  const images = checkAuditManifest(doc);
  const catalog = auditCatalog(doc, key => check(root + "/" + key + ".webp", "photo", images.get(key)));
  const phone = process.argv[2] === "--phone";
  const { server } = await startStorefrontV2({
    ...catalog, list: query => ({ ...catalog.list(query), batch: doc.date, source: "cloud-trial" })
  }, { port: phone ? 0 : 11696, recordFixture: () => "reject" });
  assert.equal(server.address().address, "127.0.0.1");
  // The phone launcher supplies the separate gate module over SSH stdin.
  const closeGate = phone ? await startPhone(server.address().port) : null;
  const stop = () => {
    clearInterval(heartbeat);
    clearTimeout(deadline);
    server.close();
    server.closeAllConnections();
    closeGate?.();
  };
  const deadline = setTimeout(stop, 30 * 60000);
  const heartbeat = setInterval(() => process.stdout.write(".\n"), 5000);
  process.stdout.once("error", stop);
  process.once("SIGHUP", stop);
  process.once("SIGTERM", stop);
  console.log("READY", doc.date, catalog.list({ mode: "browse" }).total);
}

serve().catch(error => {
  console.error("Cloud trial unavailable:", error.code ?? error.name, error.stack?.match(/eval\d*\]:(\d+)/)?.[1]);
  process.exit(1);
});
