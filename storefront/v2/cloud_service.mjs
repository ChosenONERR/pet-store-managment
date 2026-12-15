// Private origin only. No customer-facing listener or Feishu credentials.
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openPrivateStore } from "./cloud_store.mjs";
import { cleanEntry, inbox } from "./cloud_wishes.mjs";

export function service(store, wishes) {
  const catalog = store.follow();
  let recent = [];
  const server = createServer({ requestTimeout:10000, headersTimeout:5000 }, async (req, res) => {
    const reply = (code, body = {}) => res.writeHead(code, {
      "Cache-Control":"no-store", "X-Content-Type-Options":"nosniff",
      "Content-Type":Buffer.isBuffer(body) ? "image/webp" : "application/json; charset=utf-8"
    }).end(Buffer.isBuffer(body) ? body : JSON.stringify(body));
    try {
      if (req.socket.remoteAddress !== "127.0.0.1" ||
          req.headers.host !== "127.0.0.1:" + req.socket.localPort ||
          req.headers.origin || req.headers["sec-fetch-site"] === "cross-site") return reply(403);
      if (req.url === "/api/wishes" && req.method === "POST") {
        if (!wishes) return reply(405);
        if (!/^application\/json(?:;|$)/i.test(req.headers["content-type"] || "") ||
            req.headers["x-petstar-wish"] !== "mini") return reply(403);
        recent = recent.filter(at => at > Date.now() - 60000);
        if (recent.length >= 12) return reply(429);
        recent.push(Date.now());
        let size = 0, body;
        const chunks = [];
        for await (const chunk of req) {
          if ((size += chunk.length) > 2048) return reply(413);
          chunks.push(chunk);
        }
        try { body = cleanEntry(JSON.parse(Buffer.concat(chunks).toString())); }
        catch { return reply(422); }
        const result = await wishes.accept(body);
        return reply(result.notified ? 200 : 202, result);
      }
      if (req.method !== "GET" || req.headers["transfer-encoding"] ||
          Number(req.headers["content-length"] || 0) !== 0) return reply(405);
      const url = req.url;
      if (url.length > 2048 || /[#\\]/.test(url)) return reply(400);
      const { catalog:view, at, key, fallback } = await catalog.snapshot();
      const revision = key.slice(0,16);
      const meta = { batch:view.date, updatedAt:at, revision, source:"store-v1" };
      if (url === "/health") {
        const first = view.list().items[0];
        if (!first || !view.detail(first.id) || !await view.media("thumb", first.id)) return reply(503);
        return reply(200, { ...meta, fallback, cards:view.list().total });
      }
      if (/^\/api\/catalog(?:\?[^?]*)?$/.test(url)) {
        const params = new URLSearchParams(url.split("?")[1]);
        const filter = {};
        for (const [name, value] of params) {
          if (!["q","category","mode","offset"].includes(name) || params.getAll(name).length !== 1 ||
              value.length > 128 || /[\x00-\x1f]/.test(value)) return reply(400);
          if (name === "offset" && !/^\d{1,5}$/.test(value)) return reply(400);
          if (name === "mode" && !["","hot","browse"].includes(value)) return reply(400);
          filter[name] = name === "offset" ? Number(value) : value;
        }
        return reply(200, { ...view.list(filter), ...meta });
      }
      const item = url.match(/^\/api\/product\/(p-\d{39})$/);
      if (item) {
        const product = view.detail(item[1]);
        return product ? reply(200, { ...product, ...meta }) : reply(404);
      }
      const media = url.match(/^\/media\/(?:thumb\/(p-\d{39})|gallery\/(p-\d{39})\/(\d))\?v=([a-f0-9]{16})$/);
      if (!media || media[4] !== revision) return reply(404);
      const bytes = media[1] ? await view.media("thumb", media[1])
        : await view.media("gallery", media[2], Number(media[3]));
      return bytes ? reply(200, bytes) : reply(404);
    } catch { return reply(503); }
  });
  server.maxConnections = 64;
  return server;
}

async function main(action) {
  process.umask(0o077);
  const dir = name => fileURLToPath(new URL("../" + name, import.meta.url));
  const store = await openPrivateStore(dir("data"));
  const wishes = ["--serve","--poll","--ack"].includes(action) ? await inbox(dir("wishes")) : null;
  if (action === "--serve" || action === "--catalog") {
    const server = service(store, wishes);
    server.listen(11698, "127.0.0.1");
    process.once("SIGTERM", () => server.close());
    return;
  }
  if (action === "--poll" || action === "--health") {
    let health = null;
    try {
      const response = await fetch("http://127.0.0.1:11698/health", { signal:AbortSignal.timeout(12000), redirect:"error" });
      if (response.ok) health = await response.json();
    } catch { /* An offline origin must not stop wish delivery. */ }
    return console.log(JSON.stringify(wishes ? { health, pending:await wishes.pending() } : { health }));
  }
  const lines = createInterface({ input:process.stdin, crlfDelay:Infinity });
  const input = lines[Symbol.asyncIterator]();
  async function next(limit) {
    const { value } = await input.next();
    if (!value || value.length > limit) throw Error();
    return value;
  }
  try {
    if (action === "--ack") {
      const { id, hash } = JSON.parse(await next(256));
      await wishes.ack(id,hash);
      return console.log(JSON.stringify({ id }));
    }
    if (action !== "--receive") throw Error();
    const { key, doc, at } = JSON.parse(await next(8388800));
    const result = await store.receive(doc, key, async need => {
      console.log(JSON.stringify({ need }));
      return Buffer.from(await next(1398104), "base64");
    }, at);
    console.log(JSON.stringify({ result }));
  } finally { lines.close(); process.stdin.destroy(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv[2]).catch(() => { console.error("商城私有服务未确认"); process.exitCode = 1; });
