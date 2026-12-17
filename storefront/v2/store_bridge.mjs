// Workstation only. No export, scheduling, credentials or raw merchant data on the server.
import { readFile, writeFile, rename, stat } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { projectSyncPayload } from "./data.mjs";
import { sha, digest } from "./cloud_catalog.mjs";
import { prepareTransfer, sendPacket } from "./sync_transfer.mjs";
import { cleanEntry } from "./cloud_wishes.mjs";
import { deliverWish, sheet, notify } from "../../agent/wish_receiver.mjs";
import { sendPrivate, cli } from "../../agent/notify_storefront_owner.mjs";

const base = fileURLToPath(new URL("../../outputs/customer_storefront_preview/", import.meta.url));
const state = fileURLToPath(new URL("../../agent/state/", import.meta.url));
const json = async path => JSON.parse(await readFile(path,"utf8"));
const dayOf = at => new Date(at + 28800000).toISOString().slice(0,10);
async function optional(path) {
  try { return await json(path); } catch (e) { if (e.code !== "ENOENT") throw e; }
}
async function save(path, value) {
  const tmp = path + "." + randomUUID() + ".pending";
  await writeFile(tmp, JSON.stringify(value), { flag:"wx", mode:0o600, flush:true });
  await rename(tmp, path);
}
function checked(result, p) {
  return result?.status === "checked" && result.day === p.day && result.digest === p.digest &&
    result.coverageVerified === true && result.cards > 0 &&
    ["missing","unpriced","ambiguous","galleryIssues","membershipIssues"].every(k => result[k] === 0);
}
export async function candidate(root = base, records = state) {
  const path = join(root,"owner_checked.json");
  const p = await json(path);
  if (!digest(p.key) || !digest(p.digest) || !/^\d{4}-\d\d-\d\d$/.test(p.day)) throw Error("通过指针异常");
  const dir = join(root, "owner_sync_" + p.key);
  const request = await json(join(dir,"request.json"));
  const result = await json(join(dir,"result.json"));
  if (!checked(result,p) || request.key !== p.key || request.day !== p.day ||
      !Number.isSafeInteger(request.at) || dayOf(request.at) !== p.day) throw Error("同步结果异常");
  const manual = sha("petstar:storefront:daily:v1:" + p.day) !== p.key;
  if (!manual) {
    const receipt = await json(join(records,"storefront_daily_" + p.day + ".json"));
    if (!checked(receipt,p) || receipt.cards !== result.cards) throw Error("定时回执异常");
  } else {
    const claim = await json(join(records, "storefront_request_" + p.key + ".json"));
    if (!digest(claim.owner) || !Number.isSafeInteger(claim.at) || claim.at > request.at ||
        request.at - claim.at > 600000) throw Error("店主指令异常");
  }
  const at = request.at;
  async function packet() {
    const bytes = await readFile(join(dir,"candidate.json"));
    if (sha(bytes) !== p.digest) throw Error("候选指纹异常");
    const data = JSON.parse(bytes);
    if (data.snapshot.date !== p.day || data.chain) throw Error("批次不一致");
    const { catalog } = await projectSyncPayload(data,{ fullGallery:true });
    const built = prepareTransfer(catalog);
    if (built.doc.date !== p.day || catalog.list().total !== result.cards ||
        JSON.stringify(await json(path)) !== JSON.stringify(p)) throw Error("传输前版本变化");
    return { ...built, at };
  }
  return { at, day:p.day, cards:result.cards, packet, manual };
}

export function remote(identity, catalogOnly = false) {
  const run = action => spawn("ssh", ["-T","-o","BatchMode=yes","-o","IdentitiesOnly=yes",
    "-o","StrictHostKeyChecking=yes","-o","UpdateHostKeys=no","-o","ConnectTimeout=10",
    "-o","ClearAllForwardings=yes","-o","ForwardAgent=no","-i",identity,"ubuntu@159.75.159.236",
    "node","/home/ubuntu/petstar-store-v1/v2/cloud_service.mjs",action],
    { windowsHide:true, timeout:action === "--receive" ? 900000 : 30000, stdio:["pipe","pipe","ignore"] });
  const call = (action, payload) => new Promise((resolve,reject) => {
    const proc = run(action);
    let data = "";
    proc.on("error",reject);
    proc.stdin.on("error",reject);
    proc.stdout.setEncoding("utf8").on("data",chunk => {
      if (data.length > 65536) proc.kill();
      else data += chunk;
    });
    proc.on("close",code => {
      if (code) return reject(Error("私有连接失败"));
      try { resolve(JSON.parse(data)); } catch { reject(Error("未取得回执")); }
    });
    proc.stdin.end(payload ? JSON.stringify(payload) + "\n" : "");
  });
  return {
    poll: () => call(catalogOnly ? "--health" : "--poll"),
    ack: (id,hash) => call("--ack",{ id,hash }),
    push: packet => sendPacket(packet,run("--receive"))
  };
}

export async function relay(rows, ack, deliver) {
  if (!Array.isArray(rows) || rows.length > 20) throw Error("队列异常");
  let failed = 0;
  for (const row of rows) {
    try {
      const entry = cleanEntry({ id:row.id, text:row.text });
      if (!Number.isSafeInteger(row.at) || row.at <= 0 || row.at > Date.now()+300000) throw Error();
      if (!await deliver({ ...entry, at:row.at })) throw Error();
      if ((await ack(entry.id,sha(entry.text)))?.id !== entry.id) throw Error();
    } catch { failed++; }
  }
  return failed;
}

// Persist the private-message receipt before marking the spreadsheet row.
// A failed spreadsheet readback must not trigger a second confirmed DM.
export async function deliverOnce(entry, records = state, write = sheet, send = notify) {
  const file = join(records,"store_bridge_dm_" + sha(entry.id) + ".json");
  return deliverWish(entry,write,async row => {
    const receipt = await optional(file), hash = sha(row.text);
    if (receipt) {
      if (receipt.hash !== hash || !receipt.confirmed) throw Error("需核实消息");
      return;
    }
    await writeFile(file,JSON.stringify({ hash, confirmed:false }),{ flag:"wx",mode:0o600,flush:true });
    await send(row);
    await save(file,{ hash,confirmed:true });
  });
}

function healthy(health, local, key) {
  return health?.source === "store-v1" && !health.fallback &&
    health.updatedAt === local.at && health.batch === local.day &&
    health.cards === local.cards && key && health.revision === key.slice(0,16);
}
async function dailyReceipt(day) {
  const path = join(state,"storefront_daily_" + day + ".json");
  const receipt = await optional(path);
  // Immutable receipts predate timestamp fields. Never suppress a newer failure.
  if (receipt !== undefined) return { ...receipt, recordedAt:(await stat(path)).mtimeMs };
}
export async function tick({ cloud, local = candidate, deliver = deliverOnce, previous = {}, catalogOnly = false,
    now = Date.now(), daily = dailyReceipt }) {
  const issues = [];
  const day = dayOf(now);
  const receipt = await daily(day).catch(() => ({ status:"unreadable" }));
  const overdue = new Date(now + 28800000).getUTCHours() >= 4;
  const dailyProblem = receipt ? receipt.status !== "checked" || receipt.day !== day : overdue;
  let recoveredByManual = false;
  if (dailyProblem)
    issues.push("凌晨同步未通过或缺少回执");
  let health, pending = [], key = previous.key;
  try { ({ health, pending } = await cloud.poll()); }
  catch { return { ...previous, day, inspected:now, issues:[...issues,"腾讯云连接未确认"] }; }
  const failed = catalogOnly ? 0 : await relay(pending,cloud.ack,deliver).catch(() => 1);
  if (failed) issues.push("有心愿未确认双送，请核对待发送行及私信");
  try {
    const batch = await local();
    if (now - batch.at > 30 * 3600000) issues.push("商品已超过30小时未更新");
    if (!healthy(health,batch,key)) {
      const packet = await batch.packet();
      key = packet.key;
      if (!healthy(health,batch,key)) {
        if (health?.updatedAt > batch.at) throw Error();
        await cloud.push(packet);
        health = (await cloud.poll()).health;
        if (!healthy(health,batch,key)) issues.push("云端版本或服务健康检查未通过");
      }
    }
    if (dailyProblem && batch.manual && batch.day === day && batch.at <= now &&
        healthy(health,batch,key) && (receipt
          ? receipt.day === day && ["failed","review"].includes(receipt.status) &&
            Number.isFinite(receipt.recordedAt) && batch.at > receipt.recordedAt
          : batch.at >= Date.parse(day+"T04:00:00+08:00"))) {
      issues.shift(); // Only the daily issue; keep independent failures visible.
      recoveredByManual = true;
    }
  } catch { issues.push("商品核验或传输未确认，请核对本机与云端版本"); }
  return { day, inspected:now, key, updatedAt:health?.updatedAt, cards:health?.cards, issues, recoveredByManual };
}

export async function notice(result, previous, send) {
  const problem = result.issues.join("；");
  if (!problem && !previous.alert) return "";
  const key = "store-" + sha(result.day + ":" + problem + ":" + (previous.since || 0)).slice(0,36);
  if (previous.alert === key) return key;
  const action = problem.includes("凌晨同步") ? "。请私聊发送「商城同步状态」查看，核实后可发送「同步商城」。" : "";
  const recovery = result.recoveredByManual ? "手动同步已核验，商品同步已恢复，无需重复操作" : "同步检查已恢复正常";
  await send("商城同步｜" + result.day + " " + (problem || recovery) + action,key);
  return problem ? key : "";
}

export async function recordNotice(result, previous, send) {
  // A failed cloud poll may carry the previous status into this cycle.
  const current = { ...result, since:previous.since || 0 };
  try {
    current.alert = await notice(current,previous,send);
    delete current.noticeFailed;
    if (previous.alert && !current.alert) current.since = current.inspected;
  } catch {
    current.alert = previous.alert;
    current.noticeFailed = true;
  }
  return current;
}

async function watch(identity, once, catalogOnly) {
  const path = join(state,"store_bridge_status.json");
  const cloud = remote(identity,catalogOnly);
  do {
    const previous = await optional(path) || {};
    const result = await tick({ cloud,previous,catalogOnly });
    result.catalogOnly = catalogOnly;
    const saved = await recordNotice(result,previous,async (message,key) =>
      sendPrivate(message,key,await json(join(state,"lark_user_identity.json")),cli));
    await save(path,saved);
    if (saved.noticeFailed) {
      if (once) throw Error("提醒未确认，请手动核对飞书授权和回执");
      console.error("商城提醒未确认，将在下一轮重试，请核对飞书授权和回执");
    } else {
      console.log(result.day, result.cards || 0, result.issues.join("；") || "私有商城健康");
    }
    if (once) { if (result.issues.length) process.exitCode = 1; return; }
    await sleep(60000);
  } while (true);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [mode, identity, ...rest] = process.argv.slice(2);
  if (process.platform !== "win32" || !["--once","--watch","--catalog-watch"].includes(mode) || !identity || rest.length)
    throw Error("仅店主电脑显式运行 --once、--watch 或 --catalog-watch");
  await watch(identity,mode === "--once",mode === "--catalog-watch");
}
