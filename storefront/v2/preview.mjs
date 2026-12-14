import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { acceptNeed, summarizeNeeds, toTrialEntry } from "./needs.mjs";
import needGuard from "../miniprogram/need_guard.js";

const host = "127.0.0.1";
const html = "text/html; charset=utf-8";
const css = "text/css; charset=utf-8";
const js = "text/javascript; charset=utf-8";
const json = "application/json; charset=utf-8";
const plain = "text/plain; charset=utf-8";
const staticRoutes = new Map([
  ["/assets/sign.webp", ["sign.webp", "image/webp"]],
  ["/assets/cart.js", ["cart.js", js]],
  ["/assets/needs.js", ["needs.js", js]],
  ["/survey", ["needs.html", html]],
  ["/", ["home.html", html]],
  ["/catalog", ["catalog.html", html]],
  ["/assets/ui.css", ["ui.css", css]],
  ["/assets/tokens.css", ["tokens.css", css]],
  ["/assets/ui.js", ["ui.js", js]],
]);
const surveySubmit = "/api/survey";
const surveyLimit = 4096;
const productRoute = /^\/api\/product\/(p-[0-9]{6,})$/u;
const thumbRoute = /^\/media\/thumb\/(p-[0-9]{6,})$/u;
const galleryRoute = /^\/media\/gallery\/(p-[0-9]{6,})\/(0|[1-9][0-9]*)$/u;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; "
  + "object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const surveyCsp = csp.replace("form-action 'self'", "form-action 'none'");

function send(req, res, status, body, type = plain, policy = csp) {
  const bytes = Buffer.isBuffer(body) ? body : Buffer.from(body);
  res.writeHead(status, {
    "Content-Type": type,
    "Content-Length": bytes.length,
    "Content-Security-Policy": policy,
    "Cache-Control": "no-store",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
    "X-Robots-Tag": "noindex, nofollow",
    "Cross-Origin-Resource-Policy": "same-origin",
  });
  res.end(req.method === "HEAD" ? undefined : bytes);
}

function methodNotAllowed(req, res, allow) {
  res.setHeader("Allow", allow);
  send(req, res, 405, "不支持此请求方法。");
}

function notFound(req, res) {
  send(req, res, 404, "页面不存在。");
}

function imageType(bytes) {
  if (bytes.subarray(0, 8).equals(pngSignature)) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  // The catalog's normalized media format is WebP. Never serve an active media type.
  return "image/webp";
}

async function submit(req, res, answers, recordFixture) {
  if (req.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
    return send(req, res, 415, "请通过表单提交。");
  }
  const chunks = [];
  let size = 0;
  for await (const bytes of req.iterator({ destroyOnReturn: false })) {
    size += bytes.length;
    if (size > surveyLimit) {
      res.setHeader("Connection", "close");
      return send(req, res, 413, "内容过长。");
    }
    chunks.push(bytes);
  }
  return send(req, res, ...recordNeed(Buffer.concat(chunks).toString("utf8"), answers, recordFixture));
}

function recordNeed(text, answers, recordFixture, mini = false) {
  const answer = acceptNeed(text);
  if (!answer) return [400, "请检查填写内容。"];
  if (mini) answer.kind = "mini";
  if (needGuard.containsContact(answer.wish) || needGuard.containsContact(answer.brand))
    return [422, "请去掉联系方式后再提交。"];
  const existing = answers.get(answer.id);
  const entry = toTrialEntry(answer);
  if (existing && existing.fingerprint !== entry.fingerprint) return [409, "本次填写已提交。"];
  if (!existing && answers.size >= 200) return [503, "试填已满。"];
  let status = existing ? 200 : 201;
  if (!existing && recordFixture) {
    const result = recordFixture(answer);
    if (result === "conflict") return [409, "本次填写已提交。"];
    if (result === "duplicate") status = 200;
    else if (result !== "created") return [422, "仅限预审合成样本。"];
  }
  if (!existing) answers.set(answer.id, entry);
  return [status, '{"ok":true}', json, surveyCsp];
}

export async function startStorefrontV2(catalog, { port = 0, brandBytes, recordFixture } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new TypeError("本机预览端口无效。");
  if (!["list", "detail", "media"].every(method => typeof catalog?.[method] === "function")) {
    throw new TypeError("本机商品目录接口无效。");
  }
  if (brandBytes !== undefined && (!Buffer.isBuffer(brandBytes) || !brandBytes.subarray(0, 8).equals(pngSignature))) {
    throw new TypeError("品牌图必须是 PNG Buffer。");
  }

  const assets = new Map(await Promise.all([...staticRoutes].map(async ([route, [file, type]]) => [
    route, [await readFile(new URL(file, import.meta.url)), type],
  ])));
  if (brandBytes !== undefined) assets.set("/assets/brand.png", [Buffer.from(brandBytes), "image/png"]);

  const shared = await readFile(new URL("sheets.html", import.meta.url), "utf8");
  for (const route of ["/", "/catalog", "/survey"]) {
    const page = assets.get(route);
    page[0] = Buffer.from(page[0].toString("utf8").replace("<!-- sheets -->", () => shared));
  }
  const answers = new Map();
  let authority;
  async function route(req, res) {
    if (req.socket.remoteAddress !== host || req.headers.host !== authority || req.headersDistinct.host?.length !== 1
      || req.headers["sec-fetch-site"] === "cross-site"
      || (req.headers.origin !== undefined && (req.headersDistinct.origin?.length !== 1
        || req.headers.origin !== `http://${authority}`))) {
      return send(req, res, 403, "仅限本机预览。");
    }
    if (req.headers.expect !== undefined) {
      res.setHeader("Connection", "close");
      return send(req, res, 417, "不支持此请求预期。");
    }

    // Dispatch on the raw target. URL pathname normalization would turn some
    // non-routes (dot segments, backslashes, etc.) into allowlisted paths.
    const target = req.url;
    if (!target.startsWith("/") || target.includes("#")) return notFound(req, res);
    const queryAt = target.indexOf("?");
    const path = queryAt < 0 ? target : target.slice(0, queryAt);
    if (queryAt >= 0 && path !== "/catalog" && path !== "/api/catalog") return notFound(req, res);
    if (path === surveySubmit) {
      if (req.method !== "POST") return methodNotAllowed(req, res, "POST");
      if (req.headers.origin === undefined) return send(req, res, 403, "请从本机问卷页面提交。");
      return submit(req, res, answers, recordFixture);
    }

    const asset = assets.get(path);
    const product = path.match(productRoute);
    const thumb = path.match(thumbRoute);
    const gallery = path.match(galleryRoute);
    if (!asset && path !== "/api/catalog" && !product && !thumb && !gallery) return notFound(req, res);
    if (req.method !== "GET" && req.method !== "HEAD") return methodNotAllowed(req, res, "GET, HEAD");
    if (asset) return send(req, res, 200, ...asset);
    if (path === "/api/catalog") {
      const params = new URLSearchParams(queryAt < 0 ? "" : target.slice(queryAt + 1));
      const rawOffset = params.get("offset") || "0";
      const offset = Number(rawOffset);
      if (!/^[0-9]+$/u.test(rawOffset) || !Number.isSafeInteger(offset)) return send(req, res, 400, "分页参数无效。");
      const listed = await catalog.list({
        q: params.get("q") ?? "",
        category: params.get("category") ?? "",
        ...(params.has("subcategory") ? { subcategory: params.get("subcategory") } : {}),
        ...(["hot", "browse"].includes(params.get("mode")) ? { mode: params.get("mode") } : {}),
        offset,
        inStock: params.get("inStock") === "1",
      });
      return send(req, res, 200, JSON.stringify(listed), json);
    }
    if (product) {
      const detail = await catalog.detail(product[1]);
      return detail == null ? notFound(req, res) : send(req, res, 200, JSON.stringify(detail), json);
    }
    const index = gallery ? Number(gallery[2]) : 0;
    if (!Number.isSafeInteger(index)) return notFound(req, res);
    const bytes = await catalog.media(gallery ? "gallery" : "thumb", (gallery ?? thumb)[1], index);
    return Buffer.isBuffer(bytes) ? send(req, res, 200, bytes, imageType(bytes)) : notFound(req, res);
  }

  const onRequest = (req, res) => {
    route(req, res).catch(() => {
      if (!res.headersSent && !res.destroyed) send(req, res, 500, "本机预览暂时无法读取此内容。");
    });
  };
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, onRequest);
  server.on("checkContinue", onRequest);
  server.on("checkExpectation", onRequest);
  server.listen(port, host);
  await once(server, "listening");
  authority = `${host}:${server.address().port}`;
  server.once("close", () => answers.clear());
  const preview = { server, url: `http://${authority}`, ownerSummary: () => summarizeNeeds(answers) };
  // Only the in-process fixture driver can mark a source as mini, not a browser.
  if (recordFixture) preview.tryMini = (id, value, consent) => {
    const wish = needGuard.normalizeWish(value);
    if (consent !== true || !wish || !server.listening) return 422;
    return recordNeed(JSON.stringify({ id, kind: "quick", pets: [], goods: [], brand: "", priority: "", wish }),
      answers, recordFixture, true)[0];
  };
  return preview;
}
