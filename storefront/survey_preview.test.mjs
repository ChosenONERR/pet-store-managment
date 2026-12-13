import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmdirSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { buildPublicPage } from "./public_release_rehearsal.mjs";
import { startSurveyPreview } from "./survey_preview.mjs";
import { openSurveyTrialStore } from "./survey_store.mjs";

const fixture = {
  version: 1, date: "2026-12-11",
  products: [{ id: "39123456781", code: "1002", name: "本机测试猫粮", spec: "2 kg",
    brand: "", category: "猫粮", shelf: 1, inStock: true, price: 16.5, priceKind: "regular" }]
};

test("loopback preview serves the home, question form, and only the projected catalog", async t => {
  const { bytes } = await buildPublicPage(fixture);
  const { server, url } = await startSurveyPreview(bytes);
  t.after(() => new Promise(ok => server.close(ok)));
  assert.equal(server.address().address, "127.0.0.1");
  const home = await (await fetch(url)).text();
  assert.match(home, /找商品/);
  assert.match(home, /1 分钟问卷/);
  assert.doesNotMatch(home, /随单赠礼|美团下单|京东外卖/);
  const form = await (await fetch(url + "/survey")).text();
  assert.match(form, /在填问卷前/);
  assert.match(form, /京东外卖/);
  assert.doesNotMatch(form, /谢谢您的建议[\s\S]*您可以在美团/);
  const catalog = await (await fetch(url + "/catalog")).text();
  assert.match(catalog, /本机测试猫粮/);
  assert.doesNotMatch(catalog, /39123456781/);
  for (const path of ["/api/survey/responses", "/admin", "/index.html", "/shelf_review.json"]) {
    assert.equal((await fetch(url + path)).status, 404);
  }
  assert.equal((await fetch(url + "/api/survey")).status, 405);
});

test("validation fails closed and retries keep exactly one anonymous answer", async t => {
  const { bytes } = await buildPublicPage(fixture);
  const { server, url, count } = await startSurveyPreview(bytes);
  t.after(() => new Promise(ok => server.close(ok)));
  const answer = { id: randomUUID(), pet: "cat", brand: "回归示例", brandUnknown: false,
    awareness: ["jd", "gift"], channel: "jd", suggestion: "回归样例，不是顾客资料" };
  const post = (body, origin = url, type = "application/json") => fetch(url + "/api/survey", {
    method: "POST", headers: { Origin: origin, "Content-Type": type }, body: JSON.stringify(body)
  });
  for (const bad of [
    { ...answer, brand: "" }, { ...answer, brandUnknown: true },
    { ...answer, awareness: [] }, { ...answer, awareness: ["gift", "none"] },
    { ...answer, awareness: ["gift", "gift"] }, { ...answer, channel: "unknown" },
    { ...answer, contact: "not collected" }, { ...answer, suggestion: "字".repeat(201) }
  ]) assert.equal((await post(bad)).status, 400);
  assert.equal((await post(answer, "http://other.local")).status, 403);
  assert.equal((await post(answer, url, "text/plain")).status, 415);
  assert.equal((await post({ ...answer, suggestion: "字".repeat(5000) })).status, 413);
  assert.equal(count(), 0);
  const accepted = await Promise.all([post(answer), post({ ...answer, awareness: ["gift", "jd"] })]);
  assert.deepEqual(accepted.map(response => response.status).sort(), [200, 201]);
  for (const response of accepted) assert.deepEqual(await response.json(), { ok: true });
  assert.equal(count(), 1);
  assert.equal((await post({ ...answer, pet: "dog" })).status, 409);
  assert.equal(count(), 1);
  const unknown = { ...answer, id: randomUUID(), brand: "", brandUnknown: true, awareness: ["none"], suggestion: "" };
  assert.equal((await post(unknown)).status, 201);
  assert.equal(count(), 2);
});

test("injected trial saves before replying, replays after a lost reply and reopen, and fails closed on a SQLite lock", async () => {
  const { bytes } = await buildPublicPage(fixture);
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "petstar-survey-trial-"));
  const path = join(dir, "http.sqlite");
  const answer = { id: randomUUID(), pet: "cat", brand: " 合成品牌 ", brandUnknown: false,
    awareness: ["jd", "gift"], channel: "jd", suggestion: " 合成答卷 " };
  const post = (url, value) => fetch(url + "/api/survey", {
    method: "POST", headers: { Origin: url, "Content-Type": "application/json" }, body: JSON.stringify(value)
  });
  const list = store => store.list("2000-01-01", "2099-12-31");
  async function withPreview(check) {
    const store = openSurveyTrialStore(path);
    try {
      const preview = await startSurveyPreview(bytes, 0, { trialStore: store });
      const { server, url } = preview;
      try {
        assert.equal("count" in preview, false);
        await check(store, server, url);
      } finally { await new Promise(ok => server.close(ok)); }
    } finally { store.close(); }
  }
  try {
    await withPreview(async (store, server, url) => {
      assert.equal((await post(url, { ...answer, contact: "synthetic" })).status, 400);
      assert.deepEqual(list(store), []);
      let droppedStatus;
      server.prependOnceListener("request", (req, res) => {
        res.end = () => {
          droppedStatus = res.statusCode;
          req.socket.destroy();
          return res;
        };
      });
      await assert.rejects(post(url, answer));
      assert.equal(droppedStatus, 201);
      assert.equal(list(store).length, 1);
    });

    await withPreview(async (store, _server, url) => {
      const replay = await post(url, { ...answer, brand: "合成品牌", awareness: ["gift", "jd"] });
      assert.equal(replay.status, 200);
      assert.deepEqual(await replay.json(), { ok: true });
      assert.equal((await post(url, { ...answer, channel: "offline" })).status, 409);
      const rows = list(store);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].channel, "jd");
      assert.equal(Object.hasOwn(rows[0], "id"), false);
      for (const route of ["/api/survey/responses", "/api/survey/export", "/admin", "/http.sqlite"]) {
        assert.equal((await fetch(url + route)).status, 404);
      }
      assert.equal((await fetch(url + "/api/survey")).status, 405);

      const fresh = { ...answer, id: randomUUID() };
      const lock = new DatabaseSync(path);
      try {
        lock.exec("BEGIN IMMEDIATE");
        const failed = await post(url, fresh);
        assert.equal(failed.status, 503);
        assert.equal(await failed.text(), "暂时无法保存，请重试。");
      } finally { lock.close(); }
      assert.deepEqual(list(store), rows);
      const retried = await post(url, fresh);
      assert.equal(retried.status, 201);
      assert.deepEqual(await retried.json(), { ok: true });
      assert.equal(list(store).length, 2);
    });
  } finally {
    // Only our own synthetic fixture in the directory created above.
    if (existsSync(path)) unlinkSync(path);
    rmdirSync(dir);
  }
});
