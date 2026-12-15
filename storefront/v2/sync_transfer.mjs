import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline";
import { checkAuditManifest, checkManifest, sha } from "./cloud_catalog.mjs";
import { verifyCatalog } from "./sync_versions.mjs";
import { trialSwitch } from "./shared_night.mjs";

export function prepareTransfer(catalog) {
  return build(catalog, false);
}

export function preparePrivateAudit(catalog) {
  return build(catalog, true);
}

function build(catalog, audit) {
  if (!catalog.variantSummary || catalog.variantSummary.ambiguous || (!audit && catalog.unknownPrices.length))
    throw Error("仍有规格或价格待核");
  const { pictured, missingOptions } = verifyCatalog(catalog);
  if (pictured !== catalog.list().total || missingOptions) throw Error("图集不完整");
  const { tree, rows } = catalog.deliveryRows();
  const sources = new Map();
  function register(kind, id, n) {
    const key = sha(catalog.media(kind, id, n));
    sources.set(key, [kind, id, n]);
    return key;
  }
  for (const row of rows) {
    row.thumb = register("thumb", row.id, 0);
    row.gallery = catalog.detail(row.id).gallery.map((_, n) => register("gallery", row.id, n));
  }
  const doc = { version: audit ? "private-audit" : 1, date: catalog.date, tree, rows };
  if (audit) checkAuditManifest(doc);
  else checkManifest(doc);
  return { doc, key: sha(JSON.stringify(doc)), image(hash) {
    if (!sources.has(hash)) throw Error("请求的图片不在商品清单中");
    return catalog.media(...sources.get(hash));
  }};
}

export async function sendTrial(packet, directory) {
  const receiver = fileURLToPath(new URL("cloud_receive.mjs", import.meta.url));
  const child = spawn(process.execPath, [receiver, directory],
    { stdio: ["pipe", "pipe", "ignore"], windowsHide: true, timeout: 300000 });
  return sendPacket(packet, child);
}

export async function sendPacket(packet, child) {
  const done = new Promise(resolve => {
    child.once("error", () => resolve(false));
    child.once("close", code => resolve(code === 0));
  });
  child.stdin.on("error", () => child.stdin.destroy());
  const responses = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const sent = new Set();
  let result;
  try {
    child.stdin.write(JSON.stringify({ key: packet.key, doc: packet.doc, at: packet.at }) + "\n");
    for await (const line of responses) {
      const message = JSON.parse(line);
      if (message.result) { result = message.result; break; }
      if (sent.has(message.need)) throw Error("重复请求图片");
      const bytes = packet.image(message.need);
      if (sha(bytes) !== message.need) throw Error("发送中图片已变化");
      sent.add(message.need);
      child.stdin.write(bytes.toString("base64") + "\n");
    }
  } finally {
    responses.close();
    child.stdin.end();
  }
  if (!(await done) || !result || result.key !== packet.key || result.date !== packet.doc.date ||
      result.sent !== sent.size || result.at !== packet.at) throw Error("未取得正确的商城接收回执");
  return result;
}

// Only the original source/ownership checks can promote a shared batch to a trial.
export async function transferChecked(day, saved, directory, options) {
  const next = await trialSwitch(day, saved, options);
  if (next === saved) throw Error("当日批次未通过试选，不传输");
  return sendTrial(prepareTransfer(next.catalog), directory);
}
