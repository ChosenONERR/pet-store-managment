import {sendPrivate} from "../../agent/notify_storefront_owner.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import {run, sendBound, watch} from "./checkout_retail_notify.mjs";

const t = Date.UTC(2026, 11, 24, 16, 5);
const order = (fields = {}) => ({
  id:"a".repeat(26) + "bcdef0", confirmedAt:t, paidFen:1780, discountFen:220,
  refundedFen:0, refundAt:null, pickupAt:null, status:"待自提",
  lines:[{id:"p-" + "1".repeat(39), code:"1234", name:"猫粮", spec:"100g", unit:"袋", qty:2, price:1000}],
  ...fields
});
const refund = (at, fields = {}) => order({refundAt:at, refundedFen:1780, status:"已退款", ...fields});

// No sockets, files, real CLI, owner identity or database. Re-create the worker
// from serialized state to distinguish durable receipts from in-memory changes.
function fixture() {
  const f = {time:t, disk:null, locked:false, orders:[], since:[], sent:[], logs:[], waits:[], writes:0};
  const io = {
    now:() => f.time,
    async acquire() {
      if (f.locked) throw Error("locked");
      f.locked = true;
      return () => { f.locked = false; };
    },
    load:async () => JSON.parse(f.disk),
    save:async state => { f.writes++; f.disk = JSON.stringify(state); },
    async read({since}) {
      f.since.push(since);
      return {version:1, asOf:f.time, orders:f.orders};
    },
    async send(event, before) {
      await before();
      f.sent.push(event);
    },
    report:text => f.logs.push(text)
  };
  f.io = io;
  f.run = async (rounds = 1, overrides = {}) => {
    const signal = {aborted:false};
    await watch({...io, signal, async sleep(ms) {
      f.waits.push(ms);
      f.time += ms;
      signal.aborted = --rounds === 0;
    }, ...overrides});
  };
  return f;
}

test("only explicit watch can activate; dry run is synthetic", async () => {
  for (const args of [[], ["--send"], ["--watch","--dry-run"], ["--watch","extra"]])
    await assert.rejects(run(args), /未启动/);
  assert.match(await run(["--dry-run"]), /离线示例.*\n.*付款成功/);
});

test("activation excludes history, including payment of an old order newly refunded", async () => {
  const f = fixture();
  f.orders = [refund(t - 1, {confirmedAt:t - 20})];
  await f.run();
  assert.equal(f.sent.length, 0);
  f.orders = [refund(f.time, {confirmedAt:t - 20, pickupAt:t - 10})];
  await f.run(2);
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].text, /退款完成.*\n.*\n已退 ¥17.80｜原实付 ¥17.80.*\n当前：已退款（已提货）/);
  assert.deepEqual(f.since, [t,t,t]);
  assert.equal(f.writes, 3);
});

test("payment and verified full refund use separate durable keys, never pickup or pending refund", async () => {
  const f = fixture();
  f.orders = [order({customer:"private", phone:"private", openid:"private"})];
  await f.run(2);
  f.orders = [order({pickupAt:f.time, status:"已提货"})];
  await f.run();
  f.orders = [order({status:"退款中", pickupAt:f.time})];
  await f.run();
  assert.equal(f.sent.length, 1);
  f.orders = [refund(f.time, {pickupAt:t + 6000})];
  await f.run(2);
  assert.equal(f.sent.length, 2);
  const [paid, returned] = f.sent;
  assert.notEqual(paid.key, returned.key);
  assert.ok(f.sent.every(e => e.key.length <= 50));
  assert.match(paid.text, /付款成功.*\*{4}bcdef0\n北京时间 2026年12月25日 00:05:00\n实付 ¥17.80｜券优惠 ¥2.20\n当前：待自提\n· 猫粮（100g） × 2袋/);
  assert.doesNotMatch(JSON.stringify(f.sent), /private|a{26}|1234/);
  assert.doesNotMatch(f.disk, /private|a{26}|猫粮|bcdef0/);
});

test("invalid or partial batch cannot send a valid prefix or move watermark", async () => {
  const f = fixture();
  for (const bad of [{paidFen:0}, {confirmedAt:null}, {status:"待支付"}, {status:"已退款"},
    {refundedFen:10, refundAt:t, status:"已退款"}, {lines:[]}, {status:"已提货"}]) {
    f.orders = [order(), order({id:"2".repeat(32), ...bad})];
    await f.run();
  }
  assert.equal(f.sent.length, 0);
  assert.equal(f.writes, 1);
  assert.equal(f.logs.length, 7);
  assert.ok(f.logs.every(x => x.includes("校验失败")));
});

test("database failure backs off after completion, no overlap, no leaking errors; reset after recovery", async () => {
  const f = fixture();
  let calls = 0, busy = 0, max = 0;
  await f.run(8, {async read(options) {
    max = Math.max(max, ++busy);
    await Promise.resolve();
    f.time += 9000;
    busy--;
    if (++calls <= 6) throw Error("private");
    return f.io.read(options);
  }});
  assert.equal(max, 1);
  assert.deepEqual(f.waits, [6000,12000,24000,48000,60000,60000,3000,3000]);
  assert.match(f.logs[0], /数据库.*6 秒/);
  assert.match(f.logs.at(-1), /已恢复/);
  assert.doesNotMatch(f.logs.join(""), /private/);
  assert.equal(f.since[0], t);
});

test("restart after first failed read, wake during read, late event at overlap boundary", async () => {
  const f = fixture();
  await f.run(1, {read:async () => { throw Error("offline"); }});
  const hour = 3600_000;
  f.time += hour;
  const began = f.time;
  f.orders = [order({confirmedAt:t + 1})];
  await f.run(1, {read:options => { f.time += hour; return f.io.read(options); }});
  assert.equal(JSON.parse(f.disk).watermark, began);
  f.orders = [order({id:"2".repeat(32), confirmedAt:began - 120_000}),
    order({id:"3".repeat(32), confirmedAt:began + 60_000})];
  await f.run();
  assert.deepEqual(f.since, [t, began - 120_000]);
  assert.equal(f.sent.length, 3);
});

test("ack loss retries the same key after restart without resending earlier successes", async () => {
  const f = fixture();
  f.orders = [refund(t)];
  await f.run(1, {async send(event, before) {
    await f.io.send(event, before);
    if (f.sent.length === 2) throw Error("private");
  }});
  assert.equal(JSON.parse(f.disk).receipts[f.sent[1].key], t);
  await f.run(2);
  assert.equal(f.sent.length, 3);
  assert.equal(f.sent[1].key, f.sent[2].key);
  assert.notEqual(f.sent[0].key, f.sent[1].key);
  assert.match(f.logs[0], /回执未确认/);
  assert.doesNotMatch(f.logs.join(""), /private/);
});

test("uncertain receipt past idempotency window is held; new orders still reach owner", async () => {
  const f = fixture();
  f.orders = [order()];
  await f.run(1, {async send(event, before) {
    await f.io.send(event, before);
    throw Error("lost");
  }});
  f.time += 3600_000;
  f.orders.push(order({id:"2".repeat(32), confirmedAt:f.time}));
  await f.run(2);
  assert.equal(f.sent.length, 2);
  assert.notEqual(f.sent[0].key, f.sent[1].key);
  assert.match(f.logs.at(-1), /人工核对/);
  assert.equal(JSON.parse(f.disk).receipts[f.sent[0].key], -1);
});

test("second worker blocked before state access; malformed state and save failure stop safely", async () => {
  const f = fixture();
  await f.run(1, {async read(options) {
    await assert.rejects(f.run(), /locked/);
    return f.io.read(options);
  }});
  assert.equal(f.writes, 1);
  f.orders = [order()];
  await assert.rejects(f.run(1, {save:async () => { throw Error("private"); }}), /保存失败/);
  assert.equal(f.sent.length, 0);
  f.disk = "{}";
  await assert.rejects(f.run(), /检查点或本机时间异常/);
  assert.equal(f.locked, false);
});

test("100 items keep name, spec and qty, clipping Unicode safely within 12 KiB", async () => {
  const f = fixture();
  const lines = Array.from({length:100}, (_, i) => ({
    id:"p-" + String(i).padStart(39,"0"), code:String(i), qty:9999, price:100,
    name:"猫粮" + i + "🐈".repeat(250), spec:"大包" + "袋".repeat(500), unit:"袋".repeat(500)
  }));
  f.orders = [order({lines, paidFen:99990000, discountFen:0})];
  await f.run();
  const [{text}] = f.sent;
  assert.ok(Buffer.byteLength(text) <= 12 * 1024);
  assert.ok(text.isWellFormed());
  assert.equal(text.match(/· 猫粮\d+.*…（大包.*…） × 9999袋/g).length, 100);
  assert.match(text, /券优惠 ¥0.00/);
});

test("local owner helper with offline CLI: identity before intent, bot idempotency and strict receipt", async () => {
  const identity = {app_id:"example", open_id:"ou_mock"};
  const event = {text:"示例", key:"retail-pay-" + "a".repeat(32)};
  const calls = [];
  let result;
  const helper = {sendPrivate, async cli(args) {
    calls.push(args);
    if (args[0] === "auth") return {appId:"example", identities:{user:{openId:"ou_mock"}}};
    return result;
  }};
  const before = () => calls.push("intent");
  await assert.rejects(sendBound(event, before, helper, {...identity, app_id:"other"}));
  assert.deepEqual(calls, [["auth","status","--json"]]);
  for (result of [{ok:false, data:{message_id:"fake"}}, {ok:true}, {code:0}])
    await assert.rejects(sendBound(event, before, helper, identity));
  result = {ok:true, data:{message_id:"fake"}};
  await sendBound(event, before, helper, identity);
  assert.deepEqual(calls.slice(-3), [["auth","status","--json"], "intent",
    ["im","+messages-send","--as","bot","--user-id","ou_mock","--text",event.text,
      "--idempotency-key",event.key,"--format","json"]]);
  helper.cli = async () => { throw Error("飞书要求人工确认，已停止，不自动重试。"); };
  await assert.rejects(sendBound(event, before, helper, identity), /人工确认/);
});
