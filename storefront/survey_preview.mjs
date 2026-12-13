// The CLI stays on loopback. A temporary direct-IP test is programmatic and memory-only.
import { createServer } from "node:http";
import { lstat, readFile, realpath } from "node:fs/promises";
import { isIPv4 } from "node:net";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const host = "127.0.0.1";
const outputRoot = fileURLToPath(new URL("../outputs/customer_storefront_preview", import.meta.url));
const media = { html: "text/html; charset=utf-8", css: "text/css; charset=utf-8", js: "text/javascript; charset=utf-8" };
const choices = {
  pet: ["cat", "dog", "both", "other"],
  awareness: ["meituan", "taobao", "jd", "gift", "selfShop", "none"],
  channel: ["meituan", "taobao", "jd", "offline", "other"]
};
const fields = ["id", "pet", "brand", "brandUnknown", "awareness", "channel", "suggestion"];
const bodyLimit = 4096;
const maxAnswers = 200;
const maxDirectTrialMs = 30 * 60 * 1000;
const directTrialNotice = '<p class="shell"><strong>内部测试：请勿填写真实资料</strong></p>';
const csp = "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
const catalogCsp = "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

function acceptAnswer(raw) {
  if (!raw || Object.getPrototypeOf(raw) !== Object.prototype
    || Object.keys(raw).length !== fields.length || !fields.every(key => Object.hasOwn(raw, key))) return null;
  const { id, pet, brand, brandUnknown, awareness, channel, suggestion } = raw;
  if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(id)
    || !choices.pet.includes(pet) || typeof brand !== "string" || brand.length > 120
    || typeof brandUnknown !== "boolean" || brandUnknown === !!brand.trim()
    || !choices.channel.includes(channel) || typeof suggestion !== "string" || suggestion.length > 200
    || !Array.isArray(awareness) || !awareness.length || awareness.length > choices.awareness.length
    || !awareness.every(option => choices.awareness.includes(option))
    || new Set(awareness).size !== awareness.length || awareness.includes("none") && awareness.length !== 1) return null;
  return { id, pet, brand: brand.trim(), brandUnknown, awareness: [...awareness].sort(), channel, suggestion: suggestion.trim() };
}

function respond(res, status, bytes, contentType = "text/plain; charset=utf-8", policy = csp) {
  res.writeHead(status, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": policy,
    "X-Robots-Tag": "noindex, nofollow"
  });
  res.end(bytes);
}

async function readCatalog(catalog) {
  const root = await realpath(outputRoot);
  const absolute = resolve(catalog);
  if (basename(absolute) !== "reviewed_preview.html" || dirname(dirname(absolute)) !== root
    || await realpath(absolute) !== absolute || !(await lstat(absolute)).isFile()) {
    throw new Error("仅接受找货预览目录里的独立 reviewed_preview.html。");
  }
  return readFile(absolute);
}

async function getAssets(bytes) {
  if (!Buffer.isBuffer(bytes)) throw new Error("本机候选页必须先读入内存。");
  const html = bytes.toString("utf8");
  if (!html.includes("globalThis.StorefrontSnapshot = ") || !html.includes('name="robots" content="noindex, nofollow"')) {
    throw new Error("请选择已经本地验收的顾客找货候选页。");
  }
  const routes = { "/": "home.html", "/survey": "survey.html", "/survey.css": "survey.css", "/tokens.css": "tokens.css", "/survey.js": "survey.js" };
  const assets = new Map(await Promise.all(Object.entries(routes).map(async ([url, file]) => [
    url, [await readFile(new URL(file, import.meta.url)), media[file.split(".").at(-1)], csp]
  ])));
  assets.set("/catalog", [bytes, media.html, catalogCsp]);
  return assets;
}

export function normalizeReleaseTrialOrigin(value) {
  const parsed = typeof value === "string" ? URL.parse(value) : null;
  // Match the original serialization, not a repaired URL (including an explicit :443).
  if (!parsed || parsed.protocol !== "https:" || parsed.origin !== value || parsed.hostname.length > 253
    || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+test$/u.test(parsed.hostname) || parsed.port) {
    throw new Error("发布试验来源必须是规范的 HTTPS .test 域名来源。");
  }
  return parsed.origin;
}

function normalizeDirectTrial(options, port) {
  if (!options || typeof options !== "object" || Array.isArray(options)) throw new Error("直连试验配置无效。");
  const { origin, listenAddress, allowedAddress, durationMs = maxDirectTrialMs } = options;
  const parsed = typeof origin === "string" ? URL.parse(origin) : null;
  // The URL names the browser-facing IP; the bind address is separately restricted to local interfaces.
  if (port < 1024 || parsed?.protocol !== "http:" || !isIPv4(parsed.hostname) || parsed.origin !== origin
    || parsed.port !== String(port)) {
    throw new Error("直连试验来源必须是规范的 HTTP IPv4 来源，显式端口须与监听端口一致且不低于 1024。");
  }
  if (typeof listenAddress !== "string" || !isIPv4(listenAddress)) {
    throw new Error("直连试验监听地址必须是精确的私有 IPv4 或 127.0.0.1。");
  }
  const [first, second] = listenAddress.split(".").map(Number);
  if (listenAddress !== host && first !== 10 && !(first === 172 && second >= 16 && second <= 31)
    && !(first === 192 && second === 168)) {
    throw new Error("直连试验监听地址必须是精确的私有 IPv4 或 127.0.0.1。");
  }
  if (typeof allowedAddress !== "string" || !isIPv4(allowedAddress)) throw new Error("直连试验必须指定一个精确的 IPv4 对端。");
  if (!Number.isInteger(durationMs) || durationMs < 1 || durationMs > maxDirectTrialMs) {
    throw new Error("直连试验时长必须为正整数毫秒且不超过 30 分钟。");
  }
  return { origin, authority: parsed.host, listenAddress, allowedAddress, durationMs };
}

export async function startSurveyPreview(catalogBytes, port = 0, { trialStore, releaseTrialOrigin, directTrial } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("本机预览端口无效。");
  if (directTrial !== undefined && (releaseTrialOrigin !== undefined || trialStore !== undefined)) {
    throw new Error("直连试验不可同时启用发布试验来源或本机试验库。");
  }
  if (releaseTrialOrigin !== undefined && trialStore !== undefined) throw new Error("发布试验只保留内存答卷，不可注入本机试验库。");
  if (trialStore !== undefined && typeof trialStore?.record !== "function") throw new Error("本机问卷试验库无效。");
  const direct = directTrial === undefined ? undefined : normalizeDirectTrial(directTrial, port);
  const releaseOrigin = releaseTrialOrigin === undefined ? undefined : normalizeReleaseTrialOrigin(releaseTrialOrigin);
  const releaseHostname = releaseOrigin === undefined ? undefined : new URL(releaseOrigin).hostname;
  const assets = await getAssets(catalogBytes);
  if (direct) {
    for (const route of ["/", "/survey"]) {
      const [bytes, type, policy] = assets.get(route);
      const markup = bytes.toString("utf8");
      if (!markup.includes("<body>")) throw new Error("直连试验页面无法插入内部测试提示。");
      assets.set(route, [markup.replace("<body>", `<body>\n  ${directTrialNotice}`), type, policy]);
    }
  }
  const answers = new Map();
  const listenAddress = direct?.listenAddress ?? host;
  let directDeadline = 0;
  const onRequest = (req, res) => {
    if (direct && (req.socket.remoteAddress !== direct.allowedAddress || performance.now() >= directDeadline)) {
      return respond(res, 403, "仅限指定对端进行内部测试。");
    }
    const authority = direct?.authority ?? `${host}:${server.address().port}`;
    // Trial modes check the original headers, never forwarding headers.
    const origin = direct?.origin ?? releaseOrigin ?? `http://${authority}`;
    if (req.headers.host !== (releaseHostname ?? authority)
      || ((direct || releaseHostname !== undefined) && req.headersDistinct.host?.length !== 1)
      || req.headers["sec-fetch-site"] === "cross-site") {
      return respond(res, 403, "仅限本机预览。");
    }
    if (direct && req.headers.origin !== undefined
      && (req.headers.origin !== origin || req.headersDistinct.origin?.length !== 1)) {
      return respond(res, 403, "请从内部测试页面访问。");
    }
    const expect = direct ? req.headers.expect?.toLowerCase() : undefined;
    if (expect !== undefined && expect !== "100-continue") return respond(res, 417, "不支持此请求预期。");
    if (req.method === "GET" && assets.has(req.url)) return respond(res, 200, ...assets.get(req.url));
    if (req.url !== "/api/survey") return respond(res, 404, "页面不存在。");
    if (req.method !== "POST") {
      res.setHeader("Allow", "POST");
      return respond(res, 405, "问卷只接受提交，不提供读取。");
    }
    if (req.headers.origin !== origin) return respond(res, 403, "请从本机问卷页面提交。");
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/iu.test(req.headers["content-type"] || "")) {
      return respond(res, 415, "仅接受问卷 JSON。");
    }
    if (Number(req.headers["content-length"]) > bodyLimit) return respond(res, 413, "问卷内容过长。");
    if (expect === "100-continue") res.writeContinue();

    let size = 0;
    const chunks = [];
    req.on("data", chunk => {
      size += chunk.length;
      if (size <= bodyLimit) chunks.push(chunk);
      else if (!res.writableEnded) respond(res, 413, "问卷内容过长。");
    });
    req.on("error", () => { if (!res.writableEnded) respond(res, 400, "未收到完整答案。"); });
    req.on("end", () => {
      if (req.aborted || res.writableEnded) return;
      if (direct && performance.now() >= directDeadline) return respond(res, 403, "内部测试已结束。");
      let answer;
      try { answer = acceptAnswer(JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)))); }
      catch { return respond(res, 400, "问卷请求无效。"); }
      if (!answer) return respond(res, 400, "请检查答案。");
      const { id, ...data } = answer;
      if (trialStore) {
        let result;
        try { result = trialStore.record(id, data); }
        catch { return respond(res, 503, "暂时无法保存，请重试。"); }
        if (result === "conflict") return respond(res, 409, "同一次试填的内容不一致。");
        if (result !== "created" && result !== "duplicate") return respond(res, 503, "暂时无法保存，请重试。");
        return respond(res, result === "created" ? 201 : 200, '{"ok":true}', "application/json; charset=utf-8");
      }
      const packed = JSON.stringify(data);
      const previous = answers.get(id);
      if (previous !== undefined && previous !== packed) return respond(res, 409, "同一次试填的内容不一致。");
      if (previous === undefined) {
        if (answers.size >= maxAnswers) return respond(res, 503, "本机试填已满。");
        answers.set(id, packed);
      }
      // Never echo answers or expose a receipt lookup, even on replay.
      return respond(res, previous === undefined ? 201 : 200, '{"ok":true}', "application/json; charset=utf-8");
    });
  };
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000 }, onRequest);
  if (direct) {
    // Don't send Node's automatic provisional response before checking the peer and headers.
    server.on("checkContinue", onRequest);
    server.on("checkExpectation", onRequest);
  }
  await new Promise((ok, fail) => {
    server.once("error", fail);
    server.listen(port, listenAddress, () => {
      if (direct) {
        directDeadline = performance.now() + direct.durationMs;
        const timer = setTimeout(() => {
          server.close();
          server.closeAllConnections();
        }, direct.durationMs);
        server.once("close", () => {
          clearTimeout(timer);
          directDeadline = 0;
          answers.clear();
        });
      }
      ok();
    });
  });
  const preview = {
    server,
    url: `http://${listenAddress}:${server.address().port}`,
  };
  // Only in-memory previews expose a count; SQLite trials verify saved rows through the store.
  return trialStore ? preview : { ...preview, count: () => answers.size };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [catalog, port = "4371", ...extra] = process.argv.slice(2);
  try {
    if (!catalog || extra.length || !/^\d{1,5}$/u.test(port)) throw new Error("用法：node storefront/survey_preview.mjs <已验候选页> [本机端口]");
    const { url } = await startSurveyPreview(await readCatalog(catalog), Number(port));
    process.stdout.write(`本机试填，退出后清空：${url}\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
