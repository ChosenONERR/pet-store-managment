import test from "node:test";
import assert from "node:assert/strict";
import { deliver, describe, run, sendPrivate } from "../agent/notify_storefront_owner.mjs";
import { summarize } from "../storefront/v2/owner_check.mjs";

const day = "2026-12-12";
function batch(codes = [], date = day, ambiguous = 0) {
  const download = { submissionMatched: true, scopeConfirmed: true, historyMatched: true };
  return summarize(date, {
    online: true,
    night: { businessDay: date, download, hasCategoryColumns: true },
    history: { healthyNight: true, uniqueTime: true, download },
    gallery: { night: { businessDay: date }, comparison: { complete: true } },
    saved: { pictured: 3, catalog: { date, list: () => ({ total: 3 }),
      variantSummary: { ambiguous }, unknownPrices: codes.map(code => ({ code, name: "private" })) } }
  });
}

test("默认预览、在线预览都不发消息；拒绝仅本机发送及未知参数", async () => {
  const preview = (...args) => run([day, ...args], async (date, online) => {
    assert.equal(online, args.includes("--online"));
    return { ...batch(["private"]), online };
  }, assert.fail);
  for (const result of [await preview(), await preview("--online")]) {
    assert.equal(result.code, 2);
    assert.match(result.text, /不发送/);
    assert.doesNotMatch(result.text, /private|fingerprint/);
  }
  await assert.rejects(preview("--send"), /显式/);
  await assert.rejects(preview("--online", "--send", "--prices"), /用法/);
  assert.equal((await run([day, "--online", "--send"], assert.fail, async d => d)).text, day);
});

test("连续正常静默，异常跨日去重、等量换品再提醒，恢复只发一次，再次异常用新键", async () => {
  let state = null;
  const sent = [];
  const check = report => deliver(report, state, (text, key) => sent.push({ text, key }), next => { state = next; });
  await check(batch());
  await check(batch());
  assert.equal(sent.length, 0);
  const tomorrow = "2026-12-13";
  await check(batch(["one", "two"]));
  await check(batch(["two", "one"], tomorrow));
  assert.equal(sent.length, 1);
  assert.equal(state.day, tomorrow);
  await assert.rejects(check(batch()), /历史/);
  await check(batch(["one", "three"], tomorrow));
  assert.equal(sent.length, 2);
  await check(batch([], tomorrow));
  await check(batch([], tomorrow));
  assert.equal(sent.length, 3);
  assert.match(sent[2].text, /已恢复/);
  await check(batch(["one", "two"], tomorrow));
  assert.equal(new Set(sent.map(s => s.key)).size, 4);
  assert.ok(sent.every(s => s.key.length <= 50));
  assert.doesNotMatch(JSON.stringify([sent, state]), /private|one|two|three/);
});

test("缺日结不报下游失败；规格冲突单独提示；不拿离线检查解除告警", async () => {
  const report = summarize(day, { online: true });
  assert.match(describe(report), /日结/);
  assert.doesNotMatch(describe(report), /下载历史|图序/);
  assert.match(describe(batch([], day, 1)), /规格/);
  await assert.rejects(deliver({ ...batch(), online: false }, null, assert.fail, assert.fail), /本机/);
  await assert.rejects(deliver(batch(), {}, assert.fail, assert.fail), /损坏/);
});

test("发送失败不写成功状态，重试沿用同一防重键", async () => {
  let key;
  const report = batch(["a"]);
  await assert.rejects(deliver(report, null, (_, k) => {
    key = k;
    throw new Error("failure");
  }, assert.fail), /failure/);
  let saved;
  await deliver(report, null, (_, k) => assert.equal(k, key), s => { saved = s; });
  assert.deepEqual(Object.keys(saved).sort(), ["active", "day", "event"]);
});

test("仅允许匹配的店主与应用；私聊必须取得成功回执", async () => {
  const owner = { open_id: "ou_fake", app_id: "fake" };
  const status = { appId: "fake", identities: { user: { openId: "ou_fake" } } };
  const calls = [];
  const send = (cache, response) => sendPrivate("sample", "test", cache, async args => {
    if (args[0] === "auth") return status;
    calls.push(args);
    return response;
  });
  await assert.rejects(send({ ...owner, open_id: "ou_other" }), /不一致/);
  await assert.rejects(send({ ...owner, app_id: "other" }), /不一致/);
  assert.equal(calls.length, 0);
  await assert.rejects(send(owner, { ok: true }), /回执/);
  await assert.rejects(send(owner, { ok: false, data: { message_id: "fake" } }), /回执/);
  await send(owner, { ok: true, data: { message_id: "fake" } });
  assert.deepEqual(calls.at(-1), ["im", "+messages-send", "--as", "bot", "--user-id", "ou_fake",
    "--text", "sample", "--idempotency-key", "test", "--format", "json"]);
});
