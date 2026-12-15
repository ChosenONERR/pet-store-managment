import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { checkOwner } from "../storefront/v2/owner_check.mjs";

const exec = promisify(execFile);
const receipt = new URL("./state/storefront_owner_notice.json", import.meta.url);
const identity = new URL("./state/lark_user_identity.json", import.meta.url);
const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const hashPattern = /^[a-f0-9]{64}$/;

function visibleIssues(report) {
  // Missing night evidence means the two dependent probes were never run.
  if (!report.issues.some(issue => issue.key === "night")) return report.issues;
  return report.issues.filter(issue => !["history", "gallery"].includes(issue.key));
}

export function describe(report, recovered = false) {
  const { local, day, online } = report;
  const issues = visibleIssues(report);
  const title = recovered ? "复查已恢复" : issues.length ? "需要核对" : "本次未发现异常";
  const scope = !online ? "仅本机预览" : issues.some(i => i.key === "night") ? "未核对商家页" : "含商家页核对";
  const lines = ["星伴商城 · " + title, "业务日 " + day + "（" + scope + "）"];
  if (local) lines.push("留存版 " + local.date + " · 有图 " + local.pictured + "/" + local.total);
  if (report.candidate) lines.push("当日候选 " + report.candidate.cards + " 张商品卡 · "
    + (report.candidate.unpriced === 0 ? "待核价 0 项 · " : "")
    + (report.candidate.checked ? "核对通过，未换版" : "待核对，未换版"));
  // Only owner_check's fixed Chinese summaries, never source rows or CLI logs.
  for (const issue of issues) lines.push("· " + issue.message);
  if (issues.some(i => i.key === "price") && local?.date === day && !issues.some(i => i.key === "rollback"))
    lines.push("可按该业务日导出待核价 Excel，逐项核对。");
  lines.push("仅检查，未发布或改动商品。");
  return lines.join("\n");
}

export async function deliver(report, previous, send, save) {
  if (report.online !== true) throw new Error("本机检查不可发送或解除告警。");
  if (previous !== null) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(previous?.day) || !Number.isFinite(Date.parse(previous.day))
        || new Date(previous.day).toISOString().slice(0, 10) !== previous.day
        || !hashPattern.test(previous.event) || !(previous.active === null || hashPattern.test(previous.active)))
      throw new Error("商城提醒回执损坏，请先核对。");
    if (previous.day > report.day) throw new Error("历史复查不能覆盖较新的提醒。");
  }
  const issues = visibleIssues(report);
  const active = issues.length ? digest(issues.map(i => JSON.stringify([i.key, i.message, i.fingerprint])).sort()) : null;
  const changed = active !== (previous?.active ?? null);
  const event = changed ? digest(["storefront", previous?.event, active]) : previous?.event ?? digest("initial");
  if (changed) await send(describe(report, !active), "store-" + event.slice(0, 40));
  if (changed || previous?.day !== report.day) await save({ day: report.day, active, event });
  return changed ? (active ? "已发送异常提醒" : "已发送恢复通知") : (active ? "异常未变，未重复发送" : "正常，无需通知");
}

export async function cli(args) {
  try {
    const entry = join(process.env.APPDATA, "npm/node_modules/@larksuite/cli/scripts/run.js");
    const { stdout } = await exec(process.execPath, [entry, ...args], { windowsHide: true, timeout: 45000 });
    return JSON.parse(stdout);
  } catch (e) {
    if (e.code === 10) throw new Error("飞书要求人工确认，已停止，不自动重试。");
    throw new Error("飞书命令未成功，请核对授权与私聊记录后再试。");
  }
}

export async function sendPrivate(text, key, cached, invoke) {
  const status = await invoke(["auth", "status", "--json"]);
  const user = status?.identities?.user;
  const id = user?.openId || user?.open_id;
  if (status?.ok === false || !/^ou_[a-zA-Z0-9_-]+$/.test(id) || !status.appId
      || id !== cached?.open_id || status.appId !== cached.app_id)
    throw new Error("当前飞书用户或应用与店主记录不一致，已停止发送。");
  const result = await invoke(["im", "+messages-send", "--as", "bot", "--user-id", id,
    "--text", text, "--idempotency-key", key, "--format", "json"]);
  if (result?.ok !== true || !result.data?.message_id)
    throw new Error("未取得有效飞书发送回执，请核对私聊记录。");
}

async function readReceipt() {
  try { return JSON.parse(await readFile(receipt, "utf8")) ?? false; }
  catch (e) {
    if (e.code === "ENOENT") return null;
    throw new Error("无法读取商城提醒回执，已停止发送。");
  }
}

async function saveReceipt(state) {
  const temp = new URL("./storefront_owner_notice." + randomUUID() + ".tmp", receipt);
  try {
    await writeFile(temp, JSON.stringify(state), { flag: "wx" });
    await rename(temp, receipt);
  } catch { throw new Error("提醒状态未保存，重试前请检查飞书私聊记录。"); }
}

async function notify(day) {
  if (process.platform !== "win32") throw new Error("仅在本机 Windows 经营助手运行。");
  // A Windows named pipe is released even when an interrupted process exits.
  const lock = createServer(socket => socket.destroy());
  await new Promise((resolve, reject) => {
    lock.once("error", () => reject(new Error("商城提醒正在运行或无法加锁。")));
    lock.listen("\\\\.\\pipe\\petstar-storefront-owner-notice-v1", resolve);
  });
  try {
    const previous = await readReceipt();
    const report = await checkOwner(day, true);
    return await deliver(report, previous, async (text, key) => {
      let cached;
      try { cached = JSON.parse(await readFile(identity, "utf8")); }
      catch { throw new Error("无法核对店主收件人，请先检查经营助手授权。"); }
      await sendPrivate(text, key, cached, cli);
    }, saveReceipt);
  } finally { lock.close(); }
}

export async function run([day, ...flags], check = checkOwner, post = notify) {
  if (!day || flags.some(f => !["--online", "--send"].includes(f)) || new Set(flags).size !== flags.length)
    throw new Error("用法：YYYY-MM-DD [--online [--send]]");
  const online = flags.includes("--online");
  if (flags.includes("--send")) {
    if (!online) throw new Error("发送必须显式指定 --online --send。");
    return { text: await post(day), code: 0 };
  }
  const report = await check(day, online);
  return { text: "预览，不发送、不更新回执\n" + describe(report), code: report.issues.length ? 2 : 0 };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await run(process.argv.slice(2));
    console.log(result.text);
    process.exitCode = result.code;
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
