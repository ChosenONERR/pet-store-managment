// Invoked in a private trial bundle only. All HTTP checks stay on loopback.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createInterface } from "node:readline";
import { openTrial } from "./cloud_store.mjs";
import { digest, sha } from "./cloud_catalog.mjs";
import { startStorefrontV2 } from "./preview.mjs";

const store = await openTrial(process.argv[2]);
const { server, url } = await startStorefrontV2(store.follow());
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const reply = obj => process.stdout.write(JSON.stringify(obj) + "\n");
const get = path => fetch(url + path, { signal: AbortSignal.timeout(5000) });
try {
  assert.equal(server.address().address, "127.0.0.1");
  reply({ ready: true });
  for await (const line of lines) {
    if (line === "stop") break;
    const { key, rollback } = JSON.parse(line);
    assert.ok(digest(key));
    if (rollback) {
      assert.ok(digest(rollback));
      await store.rollback(rollback);
    }
    const active = await store.current();
    assert.equal(active.key, key);
    assert.equal(active.fallback, false);
    assert.equal((await get("/catalog?")).status, 200);
    const result = await (await get("/api/catalog?q=KW9001")).json();
    assert.equal(result.total, 1);
    const item = result.items[0];
    assert.ok(!("quantity" in item));
    const row = await (await get("/api/product/" + item.id)).json();
    assert.equal(row.variants.length, 2);
    assert.equal(row.discountPrice, item.discountPrice);
    assert.equal((await get("/" + key + ".json")).status, 404);
    const pictures = [];
    for (const path of [row.thumb, ...row.gallery]) {
      const resp = await get(path);
      assert.equal(resp.status, 200);
      pictures.push(sha(Buffer.from(await resp.arrayBuffer())));
    }
    reply({ date: active.catalog.date, price: row.discountPrice, quantity: row.quantity, pictures });
  }
} finally {
  lines.close();
  process.stdin.destroy();
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
  reply({ closed: !server.listening });
}
