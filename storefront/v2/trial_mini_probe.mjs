// Manual integration check through the existing simulator adapter, not a phone test.
import assert from "node:assert/strict";
import mini from "../miniprogram/source.js";
import basket from "../miniprogram/basket.js";

const origin = "http://127.0.0.1:11696";
function get(url, options) {
  assert.equal(new URL(url).origin, origin);
  return fetch(url, { ...options, redirect: "error", signal: AbortSignal.timeout(8000) });
}
const result = await (await get(origin + "/api/catalog?mode=browse")).json();
assert.equal(result.source, "cloud-trial");
assert.equal(result.batch, "2026-12-14");
assert.equal(result.total, 668);
assert.equal((await get(origin + "/catalog?")).status, 200);
assert.equal((await get(origin + "/SHA256SUMS")).status, 404);
assert.equal((await get(origin + "/api/catalog", { headers: { Origin: "https://example.invalid" } })).status, 403);
const rejected = await get(origin + "/api/survey", {
  method: "POST", headers: { Origin: origin, "Content-Type": "application/json" },
  body: JSON.stringify({ id: "00000000-0000-4000-8000-000000000001", kind: "quick",
    pets: [], goods: [], brand: "", priority: "", wish: "合成试填" })
});
assert.equal(rejected.status, 422);

let platform = "android", photos = 0, app;
globalThis.App = instance => { app = instance; };
globalThis.wx = {
  getDeviceInfo: () => ({ platform }),
  getStorageSync: () => ({}), setStorageSync() {}, showToast() {},
  request({ url, success, fail }) {
    get(url).then(async res => success({ statusCode: res.status, data: res.ok ? await res.json() : null })).catch(fail);
  },
  downloadFile({ url, success, fail }) {
    get(url).then(async res => {
      const data = Buffer.from(await res.arrayBuffer());
      assert.equal(data.toString("ascii", 8, 12), "WEBP");
      assert.equal(data.readUInt32LE(4) + 8, data.length);
      success({ statusCode: res.status, tempFilePath: "trial-" + ++photos });
    }).catch(fail);
  }
};
const query = { local: "1" };
assert.equal(mini.selectSource(query).local, false);
platform = "devtools";
assert.equal(mini.selectSource({}).local, false);
await import("../miniprogram/app.js");
app.onLaunch({ query });
const api = app.source;
assert(api.local);
const hot = await api.list({ mode: "hot" });
assert.equal(hot.batch, result.batch);
assert.equal(hot.items.length, 5);
const first = await api.list({ q: "蓝氏" });
assert.equal(first.nextOffset, 5);
const second = await api.list({ q: "蓝氏", offset: first.nextOffset });
assert.equal(new Set([...first.items, ...second.items].map(x => x.id)).size, 10);
assert((await api.list({ category: "猫咪主粮" })).items.length);
const item = (await api.list({ q: "KW1054" })).items[0];
const detail = await api.detail(item.id);
assert(detail.variants.length > 1 && detail.gallery.length && detail.quantity > 0);
for (const v of detail.variants) assert.equal((await api.detail(v.id)).spec, v.spec);
assert((await Promise.all([api.sign, item.thumb, ...detail.gallery].map(mini.photo))).every(Boolean));
await app.change(item.id, 1);
const line = basket.cart(app.lines, () => detail);
assert.equal(line.count, 1);
assert.equal(line.total, (detail.discountPrice || detail.originalPrice).toFixed(2));
const tiers = (await api.list({ q: "KW4025" })).items;
assert.deepEqual(tiers.map(x => x.minimum).sort((a,b) => a-b), [5,10]);
const box = await api.detail(tiers.find(x => x.minimum === 5).id);
assert.equal(box.boxLabel, "5 条起购 · 1 盒 ¥9.85");
assert.equal(box.quantity, 0);
await app.change(box.id, 1);
assert(!Object.hasOwn(app.lines, box.id));
// In-memory stock fixture only: the real box above is sold out.
const fixture = { ...box, quantity: 5, inStock: true };
app.source = { detail: async () => fixture };
app.lines = {};
await app.change(box.id, 1);
assert.equal(app.lines[box.id], 5);
assert.equal(basket.cart(app.lines, () => fixture).total, "9.85");
await app.change(box.id, -1, fixture.minimum);
assert(!Object.hasOwn(app.lines, box.id));
console.log({ batch: hot.batch, cards: result.total, photos, variants: detail.variants.length,
  box: box.boxLabel, unavailableBlocked: true, cartVerified: true });
