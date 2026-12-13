import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, request, Server } from "node:http";
import { createConnection } from "node:net";
import test from "node:test";
import { startSurveyPreview } from "./survey_preview.mjs";

const loopback = "127.0.0.1";
const notice = "内部测试：请勿填写真实资料";
const catalog = Buffer.from(`<!doctype html><meta name="robots" content="noindex, nofollow">
<title>Synthetic catalog</title><script>globalThis.StorefrontSnapshot = {};</script>`);
const answer = { id: randomUUID(), pet: "cat", brand: "Synthetic", brandUnknown: false,
  awareness: ["gift"], channel: "jd", suggestion: "Synthetic answer, no customer data" };
const body = JSON.stringify(answer);
const closeServer = server => new Promise((ok, fail) => server.close(error => error ? fail(error) : ok()));
const config = (port, overrides) => ({ origin: `http://${loopback}:${port}`,
  listenAddress: loopback, allowedAddress: loopback, ...overrides });

async function startOnLoopback(t, overrides) {
  // Acquire a system-assigned unprivileged port; the trial itself requires an explicit port.
  const probe = createServer();
  const ready = once(probe, "listening");
  probe.listen(0, loopback);
  await ready;
  const { port } = probe.address();
  await closeServer(probe);
  const { server, url, count } = await startSurveyPreview(catalog, port, { directTrial: config(port, overrides) });
  t.after(async () => { if (server.listening) await closeServer(server); });
  assert.equal(server.address().address, loopback);
  assert.equal(url, `http://${loopback}:${port}`);
  return { server, url, port, count };
}

function send(port, path, { method = "GET", headers = {}, payload } = {}) {
  return new Promise((ok, fail) => {
    let continued = false;
    const req = request({ hostname: loopback, port, path, method, agent: false,
      signal: AbortSignal.timeout(3000), headers: { Host: `${loopback}:${port}`,
        ...(payload === undefined ? {} : { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }),
        ...headers } }, res => {
      let text = "";
      res.setEncoding("utf8");
      res.on("data", chunk => { text += chunk; });
      res.on("error", fail);
      res.on("end", () => ok({ status: res.statusCode, text, headers: res.headers, continued }));
    });
    req.on("continue", () => { continued = true; });
    req.on("error", fail);
    req.end(payload);
  });
}

test("direct trial refuses invalid configuration before any bind attempt", async t => {
  const listen = t.mock.method(Server.prototype, "listen", () => assert.fail("unexpected listen attempt"));
  const port = 48731;
  for (const [badOptions, error] of [
    [null, /配置/], [[], /配置/],
    ...[undefined, "http://localhost:48731", "https://127.0.0.1:48731", "http://127.0.0.1",
      "http://127.0.0.1:48732", "http://127.0.0.1:048731", "http://127.1:48731",
      "http://[::1]:48731", "http://127.0.0.1:48731/", "http://127.0.0.1:48731?check",
      "http://127.0.0.1:48731#check", "http://synthetic@127.0.0.1:48731"].map(origin => [config(port, { origin }), /来源/]),
    ...[undefined, "0.0.0.0", "::", "127.0.0.2", "172.15.0.1", "172.32.0.1", "192.0.2.1",
      "10.0.0.0/8", "192.168.00.1"].map(listenAddress => [config(port, { listenAddress }), /监听地址/]),
    ...[undefined, "*", "localhost", "127.0.0.0/8", "::ffff:127.0.0.1", "127.0.0.01",
      [loopback]].map(allowedAddress => [config(port, { allowedAddress }), /对端/]),
    ...[0, -1, 0.5, "1000", Infinity, 30 * 60 * 1000 + 1]
      .map(durationMs => [config(port, { durationMs }), /时长/]),
  ]) {
    await assert.rejects(startSurveyPreview(catalog, port, { directTrial: badOptions }), error);
  }
  for (const badPort of [0, 1023, 65536, "48731"]) {
    await assert.rejects(startSurveyPreview(catalog, badPort, { directTrial: config(badPort) }), /端口/);
  }
  for (const incompatible of [{ releaseTrialOrigin: "https://storefront.test" }, { trialStore: { record() {} } }]) {
    await assert.rejects(startSurveyPreview(catalog, port, { directTrial: config(port), ...incompatible }), /不可同时/);
  }
  assert.equal(listen.mock.callCount(), 0);
});

test("direct mode accepts RFC 1918 bind addresses independently of the browser-facing IP", async t => {
  // Configuration fixtures only: don't bind to any of these addresses or contact the URL.
  const noRealBind = new Error("fixture reached listen");
  const listen = t.mock.method(Server.prototype, "listen", () => { throw noRealBind; });
  const port = 48731;
  for (const listenAddress of ["10.1.2.3", "172.16.1.2", "172.31.1.2", "192.168.1.2"]) {
    await assert.rejects(startSurveyPreview(catalog, port, { directTrial: config(port,
      { listenAddress, origin: `http://192.0.2.1:${port}`, allowedAddress: "192.0.2.2" }) }), noRealBind);
    assert.deepEqual(listen.mock.calls.at(-1).arguments.slice(0, 2), [port, listenAddress]);
  }
});

test("direct trial serves only customer routes, validates Host and Origin, and keeps synthetic answers in memory", { timeout: 10000 }, async t => {
  const { server, url, port, count } = await startOnLoopback(t);
  for (const path of ["/", "/survey", "/catalog", "/survey.css", "/tokens.css", "/survey.js"]) {
    const res = await send(port, path);
    assert.equal(res.status, 200, path);
    assert.equal(res.headers["cache-control"], "no-store");
    assert.equal(res.text.includes(notice), path === "/" || path === "/survey", path);
    if (path === "/catalog") assert.equal(res.text, catalog.toString("utf8"));
  }
  for (const headers of [{ Host: loopback }, { Host: `${loopback}:${port - 1}` }, { Origin: "http://192.0.2.1:48731" }]) {
    assert.equal((await send(port, "/", { headers })).status, 403);
  }
  const post = headers => send(port, "/api/survey", { method: "POST", headers, payload: body });
  for (const headers of [
    {}, { Origin: "null" }, { Origin: `${url}/` }, { Origin: [url, url] },
    { Origin: url, Host: loopback }, { Origin: url, "Sec-Fetch-Site": "cross-site" },
    { "X-Forwarded-Origin": url }, { Origin: url, Host: loopback, "X-Forwarded-Host": new URL(url).host },
  ]) assert.equal((await post(headers)).status, 403);
  assert.equal(count(), 0);
  for (const status of [201, 200]) {
    const res = await post({ Origin: url });
    assert.equal(res.status, status);
    assert.equal(res.text, '{"ok":true}');
  }
  assert.equal(count(), 1);
  for (const path of ["/api/survey/responses", "/api/survey/export", "/admin", "/answers.sqlite",
    "/owner-export.csv", "/survey_owner_report.mjs", "/survey_preview.mjs"]) {
    for (const method of ["GET", "HEAD"]) assert.equal((await send(port, path, { method })).status, 404, path);
  }
  assert.equal((await send(port, "/api/survey")).status, 405);
  await closeServer(server);
  assert.equal(count(), 0);
});

test("direct trial checks the actual loopback peer before inspecting request headers", { timeout: 10000 }, async t => {
  const allowedAddress = "192.0.2.2"; // A config fixture, never contacted.
  const { url, port, count } = await startOnLoopback(t, { allowedAddress });
  const headers = { Origin: url, Forwarded: `for=${allowedAddress}`, "X-Forwarded-For": allowedAddress };
  for (const [path, options] of [
    ["/", { headers }], ["/survey.js", { headers: { ...headers, Host: loopback } }],
    ["/admin", {}], ["/api/survey", { method: "POST", headers: { ...headers, Expect: "100-continue" }, payload: body }],
  ]) {
    const res = await send(port, path, options);
    assert.equal(res.status, 403, path);
    assert.equal(res.text, "仅限指定对端进行内部测试。", path);
    assert.equal(res.continued, false, path);
  }
  assert.equal(count(), 0);
});

test("direct trial timer closes the listener and open connections", { timeout: 10000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const durationMs = 5000;
  const { server, url, port, count } = await startOnLoopback(t, { durationMs });
  assert.equal((await send(port, "/api/survey", { method: "POST", headers: { Origin: url }, payload: body })).status, 201);
  const connected = once(server, "connection");
  const socket = createConnection({ host: loopback, port });
  const socketClosed = once(socket, "close");
  try {
    await connected;
    t.mock.timers.tick(durationMs - 1);
    assert.equal(server.listening, true);
    assert.equal(count(), 1);
    const serverClosed = once(server, "close");
    t.mock.timers.tick(1);
    await Promise.all([serverClosed, socketClosed]);
    assert.equal(server.listening, false);
    assert.equal(count(), 0);
  } finally { socket.destroy(); }
});

test("closing a direct trial manually cancels its expiry timer", { timeout: 10000 }, async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { server } = await startOnLoopback(t);
  const close = t.mock.method(server, "close");
  await closeServer(server);
  t.mock.timers.tick(30 * 60 * 1000);
  assert.equal(close.mock.callCount(), 1, "expiry must not call close again");
});
