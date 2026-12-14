// Explicit private trials only. Never transfer the inputs.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { projectSyncPayload } from "./data.mjs";
import { auditCatalog, checkAuditManifest, checkImage, sha } from "./cloud_catalog.mjs";
import { preparePrivateAudit } from "./sync_transfer.mjs";
import { compareView, pinned, dailyPin } from "./trial_private_receive.mjs";
import { dailyPayload } from "./trial_daily.mjs";

const daily = process.argv[2] === "--daily";
const expectedKey = daily ? dailyPin : pinned;

async function read(name, digest) {
  const data = await readFile(new URL("../../outputs/customer_storefront_preview/catalog_candidate_20261213_1639/" +
    name + ".json", import.meta.url));
  if (sha(data) !== digest) throw Error("本机批次变化");
  return JSON.parse(data);
}
async function manualPayload() {
  const sample = await read("candidate", "a7fa1658fa2c95edba480eb85b0b36ff544130805a6c199d2c92d125f79513d1");
  const delta = await read("updates", "6d799fd0cfa0e885f5933c8e5a940245ffb693a6f6a226d76fbf8d7863708302");
  if (sample.manualSHA !== delta.manualSHA) throw Error("图集批次不符");
  return { ...sample, imageUpdates:delta.updates };
}
const { catalog } = await projectSyncPayload(await (daily ? dailyPayload() : manualPayload()), { fullGallery:true });
if (daily && catalog.unknownPrices.length) throw Error("定时批次缺价");
const packet = preparePrivateAudit(catalog);
if (packet.key !== expectedKey) throw Error("展示内容已变化");
const images = checkAuditManifest(packet.doc);
let size = 0;
for (const [key, limit] of images) {
  const bytes = packet.image(key);
  checkImage(bytes, key, limit);
  size += bytes.length;
}
const expected = await compareView(packet.doc, catalog);
const offline = await compareView(packet.doc, auditCatalog(packet.doc, packet.image));
if (offline.signature !== expected.signature) throw Error("本机预检不一致");
const manifest = Buffer.from(JSON.stringify(packet.doc));
console.log({ ...expected, files:images.size, size, manifest:manifest.length,
  slots:packet.doc.rows.reduce((n,r) => n + 1 + r.gallery.length, 0), unpriced:catalog.unknownPrices.length });

async function run(root, identity) {
  const started = performance.now();
  const child = spawn("ssh", ["-T","-o","BatchMode=yes","-o","IdentitiesOnly=yes",
    "-o","StrictHostKeyChecking=yes","-o","UpdateHostKeys=no","-o","ConnectTimeout=10",
    "-o","ClearAllForwardings=yes","-o","ForwardAgent=no","-i",identity,"ubuntu@159.75.159.236",
    "node",root + "/v2/trial_private_receive.mjs",root,...(daily ? ["--daily"] : [])], {windowsHide:true, timeout:900000, stdio:["pipe","pipe","inherit"]});
  const closed = once(child, "close");
  child.stdin.on("error", () => child.stdin.destroy());
  const lines = createInterface({ input: child.stdout, crlfDelay:Infinity })[Symbol.asyncIterator]();
  const next = async () => JSON.parse((await lines.next()).value ?? "{}");
  const send = async bytes => {
    const header = Buffer.alloc(4);
    header.writeUInt32BE(bytes.length);
    if (!child.stdin.write(Buffer.concat([header, bytes]))) await once(child.stdin, "drain");
  };
  let sent = 0;
  try {
    await send(manifest);
    const { need } = await next();
    if (!Array.isArray(need) || new Set(need).size !== need.length || need.some(k => !images.has(k)))
      throw Error("未获合法请求");
    console.log("请求图片数", need.length);
    for (const [index, key] of need.entries()) {
      const bytes = packet.image(key);
      checkImage(bytes, key, images.get(key));
      await send(bytes);
      sent += bytes.length;
      if ((index + 1) % 500 === 0) console.log("已发送", index + 1, sent);
    }
    child.stdin.end();
    const result = await next();
    if ((await closed)[0] !== 0 || result.key !== expectedKey || result.received !== need.length ||
        result.size !== size || result.files !== images.size || result.view?.signature !== expected.signature)
      throw Error("远程回执不一致");
    console.log({ ...result.view, sent, reused:images.size - need.length, ms:Math.round(performance.now()-started) });
  } finally { child.stdin.destroy(); if (child.exitCode === null) child.kill(); }
}

const [root, identity, ...extra] = process.argv.slice(daily ? 3 : 2);
if (root !== "--check") {
  if (!/^\/tmp\/petstar-private-[A-Za-z0-9]{8}$/.test(root) || !identity || extra.length)
    throw Error("仅限本轮独立验收目录");
  await run(root, identity);
  await run(root, identity);
}
