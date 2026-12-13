// Manual integration test: WX transport shim over an actual verified loopback version.
import assert from "node:assert/strict";
import { once } from "node:events";
import { startMiniLocal } from "./mini_local.mjs";
import source from "../miniprogram/source.js";
import basket from "../miniprogram/basket.js";

const { server, url, total, day } = await startMiniLocal();
try {
  const read = async path => {
    assert.ok(path.startsWith(url + "/"));
    const result = await fetch(path, { redirect: "error", signal: AbortSignal.timeout(8000) });
    assert.equal(result.status, 200);
    return result;
  };
  globalThis.wx = {
    getDeviceInfo: () => ({ platform: "devtools" }),
    request({ url, method, success, fail }) {
      assert.equal(method, "GET");
      read(url).then(r => r.json()).then(data => success({ statusCode: 200, data }), fail);
    }
  };
  const api = source.selectSource({ local: "1" });
  const hot = await api.list({ mode: "hot" });
  assert.equal(hot.batch, day);
  assert.ok(hot.items.length && hot.items.length <= 5);
  const image = async path => {
    const r = await read(path);
    assert.match(r.headers.get("content-type"), /^image\//);
    assert.ok((await r.arrayBuffer()).byteLength > 0);
  };
  await image(api.sign);
  const seen = new Set();
  let offset = 0, multi, pages = 0;
  do {
    const page = await api.list({ offset });
    pages++;
    for (const item of page.items) {
      assert.ok(!seen.has(item.id) && !("quantity" in item));
      seen.add(item.id);
      if (item.variantCount > 1) multi = item;
    }
    offset = page.nextOffset;
  } while (offset !== null);
  assert.equal(seen.size, total);
  const first = hot.items[0];
  await image(first.thumb);
  const detail = await api.detail(first.id);
  assert.ok(detail.gallery.length);
  for (const path of detail.gallery) await image(path);
  const amount = basket.cart({ [first.id]: 1 }, () => detail);
  assert.equal(amount.total, (first.discountPrice ?? first.originalPrice).toFixed(2));
  const category = await api.list({ category: first.category });
  assert.ok(category.items.length);
  const hits = await api.list({ q: "KW2099" });
  assert.ok(hits.items.some(i => i.code === "2099"));
  let variants = 0;
  if (multi) {
    const parent = await api.detail(multi.id);
    for (const variant of parent.variants) {
      const current = await api.detail(variant.id);
      assert.equal(current.spec, variant.spec);
      if (current.gallery.length) await image(current.gallery[0]);
      variants++;
    }
    assert.ok(variants > 1);
  }
  console.log({ day, pages, displayed: seen.size, categories: hot.categories.length,
    gallery: detail.gallery.length, variants, search: hits.items.length, priceMatched: true });
} finally {
  delete globalThis.wx;
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
}
