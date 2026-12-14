// Included only in the temporary phone session, never the normal catalog service.
import { createServer as createGate } from "node:http";
import { isIPv4 } from "node:net";
import { once as listenOnce } from "node:events";
import { execFileSync as runCommand } from "node:child_process";
import { randomUUID as uniqueId } from "node:crypto";

export function permitted(req, peer) {
  if (req.socket.remoteAddress !== peer || req.headers.host !== "159.75.159.236:18481" ||
      req.headersDistinct.host?.length !== 1 || req.method !== "GET" ||
      req.headers["x-storefront-trial"] !== "mini" || req.headers.origin ||
      req.headers["transfer-encoding"] || Number(req.headers["content-length"] || 0) !== 0) return false;
  return req.url.length <= 2048 &&
    /^\/(?:api\/catalog(?:\?[^#\\]*)?|api\/product\/p-\d{39}|assets\/sign\.webp|media\/(?:thumb\/p-\d{39}|gallery\/p-\d{39}\/\d))$/.test(req.url);
}

export async function startPhone(innerPort) {
  const [peer,, bind] = process.env.SSH_CONNECTION.split(" ");
  if (!isIPv4(peer) || !isIPv4(bind) || !/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(bind) ||
      peer === bind || peer === "0.0.0.0") throw Error("Missing trial network");
  const gate = createGate({ requestTimeout: 10000, headersTimeout: 8000 }, async (req, res) => {
    if (!permitted(req, peer)) return res.writeHead(403).end();
    try {
      const upstream = await fetch("http://127.0.0.1:" + innerPort + req.url,
        { redirect: "error", signal: AbortSignal.timeout(6000) });
      const body = Buffer.from(await upstream.arrayBuffer());
      res.writeHead(upstream.status, { "Cache-Control": "no-store",
        "Content-Type": upstream.headers.get("content-type"), "Content-Length": body.length,
        "X-Content-Type-Options": "nosniff" }).end(body);
    } catch { res.writeHead(502).end(); }
  });
  gate.maxConnections = 40;
  gate.listen(18481, bind);
  await listenOnce(gate, "listening");
  const unit = "petstar-phone-" + uniqueId();
  const rule = ["-p","tcp","-s",peer + "/32","-d",bind + "/32","--dport","18481",
    "-m","comment","--comment",unit,"-j","ACCEPT"];
  const sudo = (...args) => runCommand("sudo", ["-n", ...args], { stdio: "ignore", timeout: 8000 });
  const iptables = ["/usr/sbin/iptables","-w","4"];
  // Independent, exact rollback even if the SSH client or the node process dies.
  sudo("systemd-run","--unit=" + unit,"--on-active=30m","--timer-property=AccuracySec=1s",
    ...iptables,"-D","INPUT",...rule);
  sudo("systemctl","is-active","--quiet",unit + ".timer");
  sudo(...iptables,"-I","INPUT","1",...rule);
  sudo(...iptables,"-C","INPUT",...rule);
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    gate.close();
    gate.closeAllConnections();
    try {
      sudo(...iptables,"-D","INPUT",...rule);
      sudo("systemctl","stop",unit + ".timer");
    } catch { /* Independent timer may already have fired. */ }
  };
}
