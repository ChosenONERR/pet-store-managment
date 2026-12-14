// Local manual launcher, not a sync or deployment command.
import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";

const identity = process.argv[2];
const phone = process.argv.length === 4 && process.argv[3] === "--phone";
if (!identity || (!phone && process.argv.length !== 3)) throw Error("请指定既有 SSH 身份文件路径。");
const script = (phone ? await readFile(new URL("./trial_phone_gate.mjs", import.meta.url), "utf8") + "\n" : "")
  + await readFile(new URL("./trial_mini_cloud.mjs", import.meta.url), "utf8");
const child = spawn("ssh", ["-F", "none", "-T", "-o", "BatchMode=yes", "-o", "IdentitiesOnly=yes",
  "-o", "StrictHostKeyChecking=yes", "-o", "UpdateHostKeys=no", "-o", "ForwardAgent=no",
  "-o", "ConnectTimeout=10", "-o", "ExitOnForwardFailure=yes", "-o", "ServerAliveInterval=15",
  "-o", "ServerAliveCountMax=2", ...(phone ? ["-o", "ClearAllForwardings=yes"] :
    ["-L", "127.0.0.1:11696:127.0.0.1:11696"]),
  "-i", identity, "ubuntu@159.75.159.236", "node", "--input-type=module", "-", ...(phone ? ["--phone"] : [])],
  { windowsHide: true, timeout: 30 * 60000, stdio: ["pipe", "pipe", "pipe"] });
let ready = false;
child.stderr.resume();
child.on("error", () => { process.exitCode = 1; });
child.stdin.on("error", () => child.kill());
child.stdin.end(script);
const startup = setTimeout(() => child.kill(), 25000);
createInterface({ input: child.stdout }).on("line", line => {
  if (line !== "READY 2026-12-14 668") return;
  clearTimeout(startup);
  ready = true;
  console.log(phone ? "微信开发预览网络已就绪，限时 30 分钟。" :
    "腾讯云 12 月 14 日只读内测，限时 30 分钟：http://127.0.0.1:11696/catalog");
});
for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => child.kill());
child.once("close", code => {
  clearTimeout(startup);
  if (!ready) console.error("未连接：请核对 SSH、测试端口及云端验收版本。");
  else console.log("只读内测连接已结束。");
  if (!ready || code) process.exitCode = 1;
});
