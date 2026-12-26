// Windows owner session only. The retail feed owns trial exclusion and matching
// transaction/refund evidence. Never fall back to raw orders or client events.
import {createHash, randomUUID} from "node:crypto";
import {readFile, rename, writeFile} from "node:fs/promises";
import {createServer} from "node:net";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {pathToFileURL} from "node:url";

const live = "D:/pet_store/website";
const checkpoint = new URL("../../outputs/checkout_retail_notify.json", import.meta.url);
const overlap = 120_000;
const retryWindow = 55 * 60_000; // Lark +messages-send: one hour; leave a safety margin.
const positive = n => Number.isSafeInteger(n) && n > 0;
const timestamp = n => positive(n) && n <= 8.64e15;
const keyPattern = /^retail-(pay|refund)-[a-f0-9]{32}$/;
const date = new Intl.DateTimeFormat("zh-CN", {
  timeZone:"Asia/Shanghai", dateStyle:"long", timeStyle:"medium", hourCycle:"h23"
});
const yuan = fen => "¥" + (fen / 100).toFixed(2);
const label = value => value.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").replaceAll("<","＜").replaceAll(">","＞").trim();

function check(ok) {
  if (!ok) throw Error("零售通知数据校验失败");
}

function clip(value, bytes) {
  const text = label(value);
  if (Buffer.byteLength(text) <= bytes) return text;
  let prefix = "";
  for (const ch of text) {
    bytes -= Buffer.byteLength(ch);
    if (bytes < 3) break;
    prefix += ch;
  }
  return prefix + "…";
}

function message(order, kind, at) {
  const refund = kind === "refund";
  const pickup = order.pickupAt ? "已提货" : order.status === "待自提" ? "待自提" : "未提货";
  // Keep every quantity, including 100-line carts, in a single bounded DM.
  const budget = Math.floor(8400 / order.lines.length);
  const lines = order.lines.map(line => {
    const spec = clip(line.spec, Math.floor(budget * 0.36));
    return "· " + clip(line.name, Math.floor(budget * 0.64)) +
      (spec ? "（" + spec + "）" : "") + " × " + line.qty + clip(line.unit, 9);
  });
  return [
    "星伴商城 · " + (refund ? "退款完成" : "付款成功") + "｜尾号 ****" + order.id.slice(-6),
    "北京时间 " + date.format(at),
    (refund ? "已退 " + yuan(order.refundedFen) + "｜原" : "") +
      "实付 " + yuan(order.paidFen) + "｜券优惠 " + yuan(order.discountFen),
    "当前：" + order.status + (order.status === pickup ? "" : "（" + pickup + "）"),
    ...lines
  ].join("\n");
}

function events(feed, since) {
  check(feed?.version === 1 && timestamp(feed.asOf) && Array.isArray(feed.orders));
  const result = [], ids = new Set();
  for (const o of feed.orders) {
    check(typeof o?.id === "string" && /^[a-f0-9]{32}$/i.test(o.id) && !ids.has(o.id.toLowerCase()));
    ids.add(o.id.toLowerCase());
    check(timestamp(o.confirmedAt) && o.confirmedAt <= feed.asOf && positive(o.paidFen) &&
      Number.isSafeInteger(o.discountFen) && o.discountFen >= 0 &&
      ["待自提","已提货","退款中","已退款"].includes(o.status) &&
      (o.pickupAt === null || (timestamp(o.pickupAt) && o.pickupAt >= o.confirmedAt && o.pickupAt <= feed.asOf)) &&
      (o.status !== "已提货" || o.pickupAt !== null) && (o.status !== "待自提" || o.pickupAt === null));
    check(o.status === "已退款"
      ? o.refundedFen === o.paidFen && timestamp(o.refundAt) &&
        o.refundAt >= (o.pickupAt ?? o.confirmedAt) && o.refundAt <= feed.asOf
      : o.refundedFen === 0 && o.refundAt === null);
    check(Array.isArray(o.lines) && o.lines.length > 0 && o.lines.length <= 100);
    let subtotal = 0;
    for (const line of o.lines) {
      check(typeof line?.id === "string" && /^p-\d{39}$/.test(line.id) &&
        typeof line.code === "string" && /^\d+$/.test(line.code) &&
        typeof line.name === "string" && label(line.name) && typeof line.spec === "string" &&
        typeof line.unit === "string" && label(line.unit) && positive(line.qty) && line.qty <= 9999 && positive(line.price));
      subtotal += line.qty * line.price;
    }
    check(Number.isSafeInteger(subtotal) && subtotal - o.paidFen === o.discountFen);
    // A recent refund brings back its original payment, even before activation.
    for (const [kind, at] of [["pay",o.confirmedAt], ["refund",o.refundAt]]) {
      if (at === null || at < since) continue;
      const hash = createHash("sha256").update(o.id.toLowerCase()).digest("hex").slice(0,32);
      result.push({at, key:"retail-" + kind + "-" + hash, text:message(o, kind, at)});
    }
  }
  return result.sort((a,b) => a.at - b.at);
}

async function load() {
  try {
    const value = JSON.parse(await readFile(checkpoint, "utf8"));
    check(value !== null);
    return value;
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

async function save(state) {
  const temp = new URL("./checkout_retail_notify." + randomUUID() + ".tmp", checkpoint);
  await writeFile(temp, JSON.stringify(state), {flag:"wx", flush:true});
  await rename(temp, checkpoint);
}

class Stop extends Error {}

async function persist(state, write) {
  try { await write(state); }
  catch { throw new Stop("通知检查点保存失败，已停止；请核对本机存储和飞书私聊回执。"); }
}

async function start({load, save, now}) {
  let state;
  try {
    state = await load();
    if (state !== null) {
      check(state.version === 1 && timestamp(state.start) && timestamp(state.watermark) &&
        state.start <= state.watermark && state.watermark <= now() &&
        state.receipts && typeof state.receipts === "object" && !Array.isArray(state.receipts));
      for (const [key, value] of Object.entries(state.receipts)) {
        check(keyPattern.test(key) && (value === 0 || value === -1 || (timestamp(value) && value >= state.start)));
      }
      return state;
    }
  } catch { throw new Stop("通知检查点或本机时间异常，已停止；请核对，勿重置。"); }
  // Persist the activation boundary even if the very first database read fails.
  const at = now();
  state = {version:1, start:at, watermark:at, receipts:{}};
  await persist(state, save);
  return state;
}

// Same binding as shelf_wish_queue.mjs. Only record a potentially ambiguous
// attempt after sendPrivate has checked auth and is about to invoke IM.
export async function sendBound(event, before, {sendPrivate, cli}, identity) {
  await sendPrivate(event.text, event.key, identity, async args => {
    if (args[0] === "im") await before();
    try { return await cli(args); }
    catch (e) {
      // D's helper translates CLI exit 10; never bypass its approval gate.
      if (e?.message === "飞书要求人工确认，已停止，不自动重试。")
        throw new Stop("飞书要求人工确认，已停止发送。");
      throw e;
    }
  });
}

async function notify(event, before) {
  const helper = await import(pathToFileURL(join(live, "agent/notify_storefront_owner.mjs")));
  const identity = JSON.parse(await readFile(join(live, "agent/state/lark_user_identity.json"), "utf8"));
  await sendBound(event, before, helper, identity);
}

async function poll(state, {read, send, now, save}) {
  const since = Math.max(state.start, state.watermark - overlap);
  const began = now();
  let feed;
  try { feed = await read({since}); }
  catch { return "零售订单源读取失败，请核对数据库连接和本机授权"; }
  let batch;
  try {
    check(began >= state.watermark && feed.asOf >= state.watermark);
    batch = events(feed, since);
  } catch { return "零售订单源或时间校验失败，本轮不发送"; }

  const receipts = state.receipts;
  let failed = false;
  for (const event of batch) {
    const first = receipts[event.key];
    if (first === 0 || first === -1) continue;
    // 0 = confirmed, positive = first possible IM attempt, -1 = manual review.
    try {
      await send(event, async () => {
        const at = now();
        if (first === undefined) {
          receipts[event.key] = at;
          await persist(state, save);
        } else if (at < first || at - first >= retryWindow) {
          receipts[event.key] = -1;
          await persist(state, save);
          throw Error("待人工核对");
        }
      });
    } catch (e) {
      if (e instanceof Stop) throw e;
      if (receipts[event.key] === -1) continue;
      failed = true;
      break;
    }
    receipts[event.key] = 0;
    await persist(state, save);
  }
  if (failed) return "飞书店主绑定或发送回执未确认，水位未推进";
  // Never jump over a sleep during a slow read. Coalesce idle disk writes.
  const through = Math.min(began, feed.asOf);
  if (through - state.watermark >= 60_000) {
    state.watermark = through;
    await persist(state, save);
  }
  return null;
}

async function acquire() {
  if (process.platform !== "win32") throw new Stop("仅允许店主 Windows 本机运行。");
  // Local named pipe, no TCP listener or stale lock file after a crash.
  const lock = createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    lock.once("error", () => reject(new Stop("零售通知已在运行或本机互斥锁不可用。")));
    lock.listen("\\\\.\\pipe\\petstar-checkout-retail-notify-v1", resolve);
  });
  return () => lock.close();
}

export async function watch(io) {
  const release = await io.acquire();
  try {
    const state = await start(io);
    let wait = 3000, recovering = false, held = 0;
    while (!io.signal?.aborted) {
      const problem = await poll(state, io);
      const count = Object.values(state.receipts).filter(value => value === -1).length;
      if (count > held) io.report("有 " + count + " 条通知回执不明，已停止自动重发，请人工核对店主私聊。");
      held = count;
      if (problem) {
        wait = Math.min(wait * 2, 60_000);
        io.report(problem + "；" + wait / 1000 + " 秒后重试。");
      } else {
        if (recovering) io.report("零售通知轮询已恢复。");
        wait = 3000;
      }
      recovering = !!problem;
      await io.sleep(wait);
    }
  } finally { release(); }
}

function preview() {
  const at = Date.UTC(2026, 11, 24, 4, 0);
  const order = {
    id:"a".repeat(32), confirmedAt:at, paidFen:1800, discountFen:200, refundedFen:0,
    refundAt:null, pickupAt:null, status:"待自提",
    lines:[{id:"p-" + "1".repeat(39), code:"1", name:"示例猫粮", spec:"100g", unit:"袋", qty:2, price:1000}]
  };
  return events({version:1, asOf:at, orders:[order]}, at)[0].text;
}

export async function run(args) {
  if (args.length === 1 && args[0] === "--dry-run") return "离线示例，不发送、不读写业务数据\n" + preview();
  if (args.length !== 1 || args[0] !== "--watch") throw new Stop("未启动。仅支持 --dry-run（离线）或 --watch（授权后真实发送）。");
  await watch({
    acquire, load, save, now:Date.now, send:notify, sleep:delay, report:console.error,
    read:async options => (await import("./checkout_retail_feed.mjs")).readRetailOrders(options)
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await run(process.argv.slice(2));
    if (result) console.log(result);
  } catch (e) {
    console.error(e instanceof Stop ? e.message : "零售通知启动或运行失败，已停止。");
    process.exitCode = 1;
  }
}
