import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { request } from "node:http";
import { after, before, test } from "node:test";
import { startStorefrontV2 } from "./preview.mjs";

const calls = [];
const id = "p-000001";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jR7sAAAAASUVORK5CYII=", "base64");
const thumb = Buffer.from("524946460c000000574542505650382004000000", "hex");
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const privatePath = "C:/private/storefront/raw-inventory.xlsx";
const catalog = {
  list(query) {
    calls.push(["list", query]);
    if (query.q === "fixture-error") throw new Error(privatePath);
    return { items: [{ id, name: "猫粮" }], nextOffset: null };
  },
  async detail(productId) {
    calls.push(["detail", productId]);
    return productId === id ? { id, name: "猫粮" } : null;
  },
  media(kind, productId, index) {
    calls.push(["media", kind, productId, index]);
    if (productId !== id) return null;
    if (kind === "thumb") return thumb;
    if (index === 0) return jpeg;
    if (index === 1) return privatePath; // Must not be treated as a path or returned.
    return null;
  },
};

let preview;
before(async () => { preview = await startStorefrontV2(catalog, { brandBytes: png }); });
after(async () => {
  if (!preview) return;
  const closed = once(preview.server, "close");
  preview.server.close();
  await closed;
});

// Use raw origin-form paths rather than fetch's URL normalization. Tests send
// exactly the bytes named here (including a bare trailing '?' and dot segments).
async function send(path, { method = "GET", headers, body } = {}) {
  const response = await new Promise((resolve, reject) => {
    const req = request({
      host: "127.0.0.1", port: preview.server.address().port, path, method, headers, agent: false,
      signal: AbortSignal.timeout(5000),
    }, resolve);
    req.once("error", reject);
    req.end(body);
  });
  const chunks = [];
  for await (const chunk of response) chunks.push(chunk);
  const bytes = Buffer.concat(chunks);
  return { status: response.statusCode, headers: response.headers, bytes, text: bytes.toString("utf8") };
}

test("loopback home, catalog (including bare query), and exact v2 assets", async () => {
  assert.equal(preview.server.address().address, "127.0.0.1");
  assert.match(preview.url, /^http:\/\/127\.0\.0\.1:[0-9]+$/u);
  for (const [path, file, type] of [
    ["/", "home.html", "text/html"],
    ["/catalog", "catalog.html", "text/html"],
    ["/catalog?", "catalog.html", "text/html"],
    ["/catalog?q=%E7%8C%AB%E7%B2%AE", "catalog.html", "text/html"],
    ["/assets/ui.css", "ui.css", "text/css"],
    ["/assets/tokens.css", "tokens.css", "text/css"],
    ["/assets/ui.js", "ui.js", "text/javascript"],
  ]) {
    const reply = await send(path);
    assert.equal(reply.status, 200, path);
    const expected = await readFile(new URL(file, import.meta.url), "utf8");
    assert.equal(reply.text, expected.replace("<!-- sheets -->", await readFile(new URL("sheets.html", import.meta.url), "utf8")), path);
    assert.equal(reply.headers["content-type"], `${type}; charset=utf-8`, path);
  }
  const page = await send("/catalog?", { method: "HEAD" });
  assert.equal(page.status, 200);
  assert.equal(page.bytes.length, 0);
  assert.equal(Number(page.headers["content-length"]), (await send("/catalog")).bytes.length);
  assert.equal(page.headers["cache-control"], "no-store");
  assert.equal(page.headers["x-content-type-options"], "nosniff");
  assert.match(page.headers["content-security-policy"], /^default-src 'none';/u);
  assert.match(page.headers["content-security-policy"], /frame-ancestors 'none'/u);
  assert.doesNotMatch(page.headers["content-security-policy"], /unsafe-inline|https?:|\*/u);
  assert.deepEqual((await send("/assets/brand.png")).bytes, png);
});

test("catalog delegates decoded filters and only uses public product keys", async () => {
  const options = new URLSearchParams({ q: "猫粮 鸡肉+鱼", category: "猫主粮", offset: "24", inStock: "1" });
  const list = await send(`/api/catalog?${options}`);
  assert.equal(list.status, 200);
  assert.equal(list.headers["content-type"], "application/json; charset=utf-8");
  assert.deepEqual(JSON.parse(list.text), { items: [{ id, name: "猫粮" }], nextOffset: null });
  assert.deepEqual(calls.at(-1), ["list", { q: "猫粮 鸡肉+鱼", category: "猫主粮", offset: 24, inStock: true }]);
  assert.equal((await send("/api/catalog?")).status, 200);
  assert.deepEqual(calls.at(-1), ["list", { q: "", category: "", offset: 0, inStock: false }]);
  assert.equal((await send("/api/catalog?inStock=0")).status, 200);
  assert.equal(calls.at(-1)[1].inStock, false);
  const count = calls.length;
  assert.equal((await send("/api/catalog?offset=-1")).status, 400);
  assert.equal((await send("/api/catalog?offset=9007199254740992")).status, 400);
  assert.equal(calls.length, count);

  const detail = await send(`/api/product/${id}`);
  assert.equal(detail.status, 200);
  assert.deepEqual(JSON.parse(detail.text), { id, name: "猫粮" });
  assert.deepEqual(calls.at(-1), ["detail", id]);
  assert.equal((await send("/api/product/p-999999")).status, 404);
  assert.equal((await send("/api/product/p-1000000")).status, 404);
  assert.deepEqual(calls.at(-1), ["detail", "p-1000000"]);
  const failed = await send("/api/catalog?q=fixture-error");
  assert.equal(failed.status, 500);
  assert.doesNotMatch(failed.text, /private|xlsx|Error:/u);
});

test("media are fixed index routes and return bytes only", async () => {
  const thumbnail = await send(`/media/thumb/${id}`);
  assert.equal(thumbnail.status, 200);
  assert.deepEqual(thumbnail.bytes, thumb);
  assert.equal(thumbnail.headers["content-type"], "image/webp");
  assert.deepEqual(calls.at(-1), ["media", "thumb", id, 0]);
  const gallery = await send(`/media/gallery/${id}/0`);
  assert.equal(gallery.status, 200);
  assert.deepEqual(gallery.bytes, jpeg);
  assert.equal(gallery.headers["content-type"], "image/jpeg");
  assert.deepEqual(calls.at(-1), ["media", "gallery", id, 0]);
  const head = await send(`/media/gallery/${id}/0`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(head.bytes.length, 0);
  assert.equal(Number(head.headers["content-length"]), jpeg.length);
  const pathLike = await send(`/media/gallery/${id}/1`);
  assert.equal(pathLike.status, 404);
  assert.doesNotMatch(pathLike.text, /private|xlsx/u);
  assert.equal((await send(`/media/gallery/${id}/2`)).status, 404);
  assert.equal((await send("/media/thumb/p-999999")).status, 404);
});

test("privacy and exact-route boundaries reject filesystem names, aliases, and other APIs", async () => {
  const count = calls.length;
  for (const path of [
    "/reports", "/reports/raw-inventory.xlsx", "/raw-inventory.xlsx", "/debug", "/api/debug", "/api/report",
    "/api/catalog/export", "/source", "/outputs/customer_storefront_preview/report.md", "/home.html",
    "/catalog.html", "/catalog/", "/./catalog", "/x/../catalog", "/x/%2e%2e/catalog", "/%63atalog", "//catalog",
    "/ui.css", "/ui.js",
    "/assets/ui.css?x=1", "/assets/../tokens.css", "/assets%2fui.css", "/assets/preview.mjs", "/assets/brand.png/",
    "/api/product/123456", "/api/product/p-00001", `/api/product/${id}?raw=1`, "/api/product/%70-000001", "/api/product/../catalog",
    `/media/thumb/${id}/0`, `/media/gallery/${id}/00`, `/media/gallery/${id}/-1`, `/media/gallery/${id}/%30`,
    `/media/gallery/${id}/9007199254740992`, `/media/gallery/${id}/0/extra`, `/media/gallery/${id}/0?original=1`,
    "/media/original/p-000001", "/survey/", "/api/survey?anything", "/api/survey/export", "/survey_owner_report.mjs",
    `${preview.url}/catalog`,
  ]) {
    const response = await send(path);
    assert.equal(response.status, 404, path);
    assert.equal(response.text, "页面不存在。", path);
  }
  const unsupported = await send("/api/catalog", { method: "POST" });
  assert.equal(unsupported.status, 405);
  assert.equal(unsupported.headers.allow, "GET, HEAD");
  assert.equal(calls.length, count);
});

test("Host, Origin and cross-site guards do not give proxy headers authority", async () => {
  const local = new URL(preview.url).host;
  const count = calls.length;
  for (const headers of [
    { Host: "preview.invalid", Forwarded: `host=${local}`, "X-Forwarded-Host": local },
    { Host: "127.0.0.1" },
    { Host: local.replace("127.0.0.1", "localhost") },
    ["Host", local, "Host", "preview.invalid"],
    { Origin: "http://preview.invalid", "X-Forwarded-Origin": preview.url },
    { "Sec-Fetch-Site": "cross-site" },
  ]) {
    assert.equal((await send("/api/catalog", { headers })).status, 403);
  }
  assert.equal(calls.length, count);
  assert.equal((await send("/catalog", { headers: { Host: local, "X-Forwarded-Host": "preview.invalid" } })).status, 200);
});

test("optional needs and quick wish stay write-only and reject unintended fields", async () => {
  const form = await send("/survey");
  assert.equal(form.status, 200);
  assert.doesNotMatch(form.text, /美团|京东|淘宝|线下购买/u);
  const readAttempt = await send("/api/survey");
  assert.equal(readAttempt.status, 405);
  assert.equal(readAttempt.headers.allow, "POST");
  const answer = { id: randomUUID(), kind: "survey", pets: ["猫"], goods: [], brand: "", priority: "", wish: "合成试填" };
  const submit = (record, headers) => send("/api/survey", { method: "POST", headers, body: JSON.stringify(record) });
  const type = { "Content-Type": "application/json" };
  const valid = { ...type, Origin: preview.url };
  assert.equal((await submit(answer, type)).status, 403);
  assert.equal((await submit(answer, { ...type, Origin: "http://preview.invalid" })).status, 403);
  assert.equal((await submit(answer, ["Host", new URL(preview.url).host, "Content-Type", "application/json",
    "Origin", preview.url, "Origin", "http://preview.invalid"])).status, 403);
  assert.equal((await submit({ ...answer, wish: "字".repeat(4097) }, valid)).status, 413);
  assert.equal((await submit({ ...answer, brandUnknown: false }, valid)).status, 400);
  const created = await submit(answer, valid);
  assert.equal(created.status, 201);
  assert.equal(created.text, '{"ok":true}');
  assert.equal((await submit(answer, valid)).status, 200);
  assert.equal((await submit({ ...answer, wish: "新内容" }, valid)).status, 409);
  assert.equal(preview.ownerSummary().total, 1);
  assert.equal(preview.ownerSummary().wishes, 1);
  assert.equal((await send("/api/summary")).status, 404);
  assert.equal((await send("/api/survey")).status, 405);
});
