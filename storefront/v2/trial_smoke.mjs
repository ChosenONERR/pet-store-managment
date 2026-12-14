// One-shot isolated Node smoke test. No real data, external services or public listener.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import sample from "../miniprogram/sample.js";
import { startStorefrontV2 } from "./preview.mjs";
import { formatNeeds, toTrialEntry } from "./needs.mjs";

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
  const answer = { id: randomUUID(), kind: "quick", pets: [], goods: [], priority: "", wish: "模拟试填 猫条、猫 条和猫砂盆", brand: "" };
  async function submit(body, Origin = url) {
    const result = await fetch(url + "/api/survey", { method: "POST", headers: { "Content-Type": "application/json", Origin },
      body: JSON.stringify(body), signal: AbortSignal.timeout(5000) });
    return result.status;
  }
  for (const wish of ["微信号：sample_id", "请加我 sample01", "１３８ ００００ ００００", "trial@example.invalid"]) {
    assert.equal(await submit({ ...answer, wish }), 422);
  }
  assert.equal(await submit({ ...answer, kind: "survey", brand: "VX:example01" }), 422);
  assert.equal(ownerSummary().total, 0);
  assert.equal(await submit(answer), 201);
  assert.equal(await submit(answer), 200);
  assert.equal(await submit({ ...answer, id: answer.id.toUpperCase() }), 200);
  assert.equal(await submit({ ...answer, wish: "不同内容" }), 409);
  assert.equal(await submit(answer, "https://example.invalid"), 403);
  assert.equal(ownerSummary().total, 1);
  const survey = { ...answer, id: randomUUID(), kind: "survey", pets: ["狗", "猫"], goods: ["玩具"],
    priority: "品质", brand: "虚构品牌猫粮", wish: "猫条和犬粮、狗粮" };
  const stored = JSON.stringify(toTrialEntry(survey));
  assert.doesNotMatch(stored, /虚构品牌|猫条和犬粮|猫粮/);
  assert.equal(await submit(survey), 201);
  assert.equal(await submit({ ...survey, brand: "另一个模拟品牌" }), 409);
  assert.equal(await submit({ ...survey, pets: ["猫", "狗"] }), 200);
  assert.equal(await submit({ ...answer, id: randomUUID(), wish: "模拟试填未分类" }), 201);
  const summary = ownerSummary();
  assert.deepEqual(summary, { total: 3, sources: { quick: 2, survey: 1 }, wishes: 3, brands: 1,
    pets: { 猫: 1, 狗: 1 }, goods: { 玩具: 1 }, priority: { 品质: 1 },
    mentions: { 猫条: 2, 猫砂盆: 1, 狗粮: 1 }, unmatched: 1 });
  const report = formatNeeds(summary);
  assert.match(report, /猫条 2 份/);
  assert.doesNotMatch(report + JSON.stringify(summary), /虚构品牌|模拟试填|猫粮|未分类/);
  assert.equal((await get("/api/needs")).status, 404);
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
assert.equal(ownerSummary().total, 0);
console.log("v2 loopback OK: home, catalog, search, detail, survey, duplicate, conflict, owner topics, privacy, closed");
