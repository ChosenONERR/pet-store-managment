// Only after manual confirmation, fresh remote mktemp directories and SHA256SUMS verification.
// This sender accepts no catalog input, and only opens fixed trial programs over SSH.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { createInterface } from "node:readline";
import { makeIndex, webpPrefix } from "./shop_index.mjs";
import { prepareTransfer, sendPacket } from "./sync_transfer.mjs";

const [host, identity, runtime, folder] = process.argv.slice(2);
assert.ok(isIPv4(host) && identity && /^\/tmp\/petstar-v2-[A-Za-z0-9]{8}$/.test(runtime) &&
  /^\/tmp\/petstar-v2-trial-[A-Za-z0-9]{6}$/.test(folder));
function remote(script) {
  return spawn("ssh", ["-T", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes", "-o", "StrictHostKeyChecking=yes",
    "-o", "UpdateHostKeys=no", "-o", "ClearAllForwardings=yes", "-o", "ForwardAgent=no", "-o", "ConnectTimeout=10",
    "-i", identity, "ubuntu@" + host, "node", runtime + "/v2/" + script, folder],
    { windowsHide: true, timeout: 120000, stdio: ["pipe", "pipe", "ignore"] });
}

const image = webpPrefix + "UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA";
const alternate = webpPrefix + (await readFile(new URL("sign.webp", import.meta.url))).toString("base64");
function fixture(date, price, count, cover = image) {
  const catalog = makeIndex(date, [0, 1].map(n => {
    const id = "p-" + String(n + 1).padStart(39, "0");
    const item = { id, name: "合成试验猫粮", spec: (n + 1) + "kg", code: n ? "9002" : "9001",
      shelf: null, category: "模拟主粮", originalPrice: 19, discountPrice: price,
      inStock: true, thumb: "/media/thumb/" + id };
    return { item, quantity: count + n, sales: n, single: true, product: { ...item,
      groupId: "synthetic", paths: ["模拟主粮"], photo: image, gallery: [cover, image] } };
  }), [["模拟主粮", []]]);
  catalog.variantSummary = { visible: 2, ambiguous: 0 };
  return prepareTransfer(catalog);
}

const probe = remote("trial_ssh_probe.mjs");
const exit = once(probe, "close");
probe.stdin.on("error", () => probe.stdin.destroy());
const lines = createInterface({ input: probe.stdout });
const responses = lines[Symbol.asyncIterator]();
async function response() {
  const line = await responses.next();
  if (line.done) throw Error("未取得隔离验收回执");
  return JSON.parse(line.value);
}
async function check(packet, rollback) {
  probe.stdin.write(JSON.stringify({ key: packet.key, rollback }) + "\n");
  const first = packet.doc.rows[0];
  const actual = await response();
  assert.deepEqual(actual, { date: packet.doc.date, price: first.discountPrice, quantity: first.quantity,
    pictures: [first.thumb, ...first.gallery] });
  console.log("loopback", actual.date, "price", actual.price, "stock", actual.quantity, "images OK");
}
async function send(packet, images, changed) {
  const result = await sendPacket(packet, remote("cloud_receive.mjs"));
  assert.equal(result.sent, images);
  assert.equal(result.changed, changed);
  console.log("sent", images, "reused", result.reused, "bytes", result.transferred, "changed", changed);
  await check(packet);
}
try {
  assert.deepEqual(await response(), { ready: true });
  const first = fixture("2026-12-10", 8, 3);
  const price = fixture("2026-12-11", 7, 2);
  const photo = fixture("2026-12-12", 7, 1, alternate);
  await send(first, 1, true);
  await send(first, 0, false);
  await send(price, 0, true);
  await send(photo, 1, true);
  await assert.rejects(sendPacket(first, remote("cloud_receive.mjs")), /回执/);
  await check(photo);
  await check(price, photo.key);
  probe.stdin.write("stop\n");
  assert.deepEqual(await response(), { closed: true });
} finally {
  probe.stdin.end();
  lines.close();
}
assert.equal((await exit)[0], 0);
console.log("SSH trial complete; loopback closed");
