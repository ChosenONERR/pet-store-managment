// One-shot isolated Node smoke test. No real data, external services or public listener.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import sample from "../miniprogram/sample.js";
import { startStorefrontV2 } from "./preview.mjs";

const { server, url, ownerSummary } = await startStorefrontV2({
  list(query) {
    const page = sample.list(query);
    return { ...page, items: page.items.map(({ quantity, icon, ...item }) => item) };
  },
  detail(id) {
    const item = sample.find(id);
    return item ? { variants: [], ...item, gallery: [] } : null;
  },
  media() { return null; }
});
try {
  assert.equal(server.address().address, "127.0.0.1");
  const get = path => fetch(url + path, { signal: AbortSignal.timeout(5000) });
  for (const path of ["/", "/catalog?", "/survey", "/assets/ui.js", "/assets/sign.webp", "/assets/cart.js"]) {
    const response = await get(path);
    assert.equal(response.status, 200);
    assert.ok((await response.arrayBuffer()).byteLength > 0);
  }
  const page = await (await get("/api/catalog?mode=browse")).json();
  assert.equal(page.items.length, 5);
  assert.ok(page.items.every(p => !("quantity" in p)));
  const hits = await (await get("/api/catalog?q=KW9001")).json();
  assert.equal(hits.total, 1);
  const product = await (await get("/api/product/" + hits.items[0].id)).json();
  assert.equal(product.discountPrice, 19.9);
  const answer = { id: randomUUID(), kind: "quick", pets: [], goods: [], priority: "", wish: "模拟试填", brand: "" };
  async function submit(body, Origin = url) {
    const result = await fetch(url + "/api/survey", { method: "POST", headers: { "Content-Type": "application/json", Origin },
      body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    return result.status;
  }
  assert.equal(await submit(answer), 201);
  assert.equal(await submit(answer), 200);
  assert.equal(await submit({ ...answer, wish: "不同内容" }), 409);
  assert.equal(await submit(answer, "https://example.invalid"), 403);
  assert.equal(ownerSummary().total, 1);
  assert.equal((await get("/api/survey")).status, 405);
  assert.equal((await get("/api/summary")).status, 404);
  assert.equal((await get("/sample.js")).status, 404);
} finally {
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
}
assert.equal(server.listening, false);
console.log("v2 loopback OK: home, catalog, search, detail, survey, duplicate, conflict, privacy, closed");
