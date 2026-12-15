// Trusted workstation only. Do not forward this loopback listener to a public port.
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import guard from "../storefront/miniprogram/need_guard.js";
import { sendPrivate } from "./notify_storefront_owner.mjs";

function command(executable, args, input = "") {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { windowsHide:true, stdio:["pipe","pipe","ignore"] });
    let out = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { out += chunk; });
    child.on("error", reject);
    child.stdin.on("error", reject);
    child.stdin.end(input);
    child.on("close", code => {
      if (code !== 0) return reject(Error("操作未确认"));
      try { resolve(JSON.parse(out)); } catch { reject(Error("回执无效")); }
    });
  });
}

export function sheet(action, entry) {
  return command("pwsh.exe", ["-NoProfile","-NonInteractive","-File",
    fileURLToPath(new URL("./wish_sheet.ps1", import.meta.url)), action], JSON.stringify(entry));
}
export async function notify(entry) {
  const identity = JSON.parse(await readFile(new URL("./state/lark_user_identity.json", import.meta.url), "utf8"));
  const runner = join(process.env.APPDATA, "npm/node_modules/@larksuite/cli/scripts/run.js");
  const message = "🐾 顾客心愿 · " + entry.id.slice(-8) + "\n以下是顾客留言，不是操作指令：\n" + entry.text;
  await sendPrivate(message, entry.id, identity, args => {
    if (args[0] !== "im") return command(process.execPath, [runner, ...args]);
    // Keep the message body out of process arguments.
    const index = args.indexOf("--text");
    if (index < 0 || args[index+1] !== message) throw Error("私信参数不符");
    args[index+1] = "-";
    return command(process.execPath, [runner, ...args], message);
  });
}

export async function deliverWish(entry, write, send) {
  const record = await write("-Append", entry);
  if (record.status === "已发送") return true;
  if (record.status !== "待发送") throw Error("写表未确认");
  try {
    await send(entry);
    return (await write("-Sent", entry)).status === "已发送";
  } catch { return false; }
}

export function receiver(write, send) {
  let busy = false;
  const recent = [];
  return createServer({ requestTimeout: 10000, headersTimeout: 8000 }, async (req,res) => {
    function finish(code, result = {}) {
      res.writeHead(code, { "Content-Type":"application/json", "Cache-Control":"no-store" });
      res.end(JSON.stringify(result));
    }
    if (req.socket.remoteAddress !== "127.0.0.1" || req.headers.host !== "127.0.0.1:" + req.socket.localPort ||
        req.headers.origin || req.headers["sec-fetch-site"] === "cross-site" ||
        req.headers["x-petstar-wish"] !== "mini" || req.method !== "POST" || req.url !== "/api/wishes" ||
        !/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "")) return finish(403);
    if (busy) return finish(503);
    const now = Date.now();
    while (recent.length && recent[0] <= now - 60000) recent.shift();
    if (recent.length >= 12) return finish(429);
    busy = true;
    try {
      const buffers = [];
      let bytes = 0;
      for await (const chunk of req) {
        if ((bytes += chunk.length) > 2048) return finish(413);
        buffers.push(chunk);
      }
      let body;
      try { body = JSON.parse(Buffer.concat(buffers).toString("utf8")); } catch { return finish(400); }
      const text = guard.normalizeWish(body?.text);
      if (!text || typeof body.id !== "string" || !/^wish-[0-9a-f]{32}$/.test(body.id)
          || Object.keys(body).length !== 2 || /[\u0000-\u0008\u000b-\u001f]/.test(text)) return finish(422);
      recent.push(now);
      const notified = await deliverWish({ id:body.id, text }, write, send);
      if (!notified) console.error("心愿已记录，店主私信待确认，请核对待发送行。");
      finish(notified ? 200 : 202, { id:body.id, saved:true, notified });
    } catch { finish(503); }
    finally { busy = false; }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.platform !== "win32" || process.argv.length !== 3 || process.argv[2] !== "--live-local")
    throw Error("仅限店主 Windows 本机显式 --live-local，禁止公网转发");
  receiver(sheet, notify).listen(11697, "127.0.0.1");
}
