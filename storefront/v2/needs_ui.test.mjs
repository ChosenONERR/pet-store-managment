import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { runInNewContext } from "node:vm";

test("顾客重试沿用原编号，异常回执不清空，迟到回执不覆盖新内容", async () => {
  const button = {}, status = {}, events = {}, ids = [];
  let respond;
  const form = { id: "quick", value: "模拟猫粮",
    addEventListener(name, fn) { events[name] = fn; },
    querySelector(selector) { return selector === "button" ? button : status; },
    reset() { events.reset(); this.value = ""; }
  };
  const code = await readFile(new URL("needs.js", import.meta.url), "utf8");
  runInNewContext(code, {
    setTimeout, clearTimeout, AbortController, crypto: webcrypto,
    document: { querySelectorAll: () => [form] },
    FormData: class {
      get(name) { return name === "wish" ? form.value : ""; }
      getAll() { return []; }
    },
    fetch(url, options) {
      assert.equal(url, "/api/survey");
      ids.push(JSON.parse(options.body).id);
      return new Promise(resolve => { respond = (status, ok) => resolve({ status, json: async () => ({ ok }) }); });
    }
  });
  const submit = () => form.onsubmit({ preventDefault() {} });
  const first = submit();
  await submit();
  assert.equal(ids.length, 1);
  respond(200, false);
  await first;
  assert.equal(form.value, "模拟猫粮");
  assert.match(status.textContent, /重试/);
  const retry = submit();
  assert.equal(ids[1], ids[0]);
  form.value = "模拟猫砂";
  events.input();
  respond(201, true);
  await retry;
  assert.equal(form.value, "模拟猫砂");
  assert.equal(status.textContent, "");
  const last = submit();
  assert.notEqual(ids[2], ids[0]);
  respond(200, true);
  await last;
  assert.match(status.textContent, /试填成功/);
  assert.equal(form.value, "");
  assert.equal(button.disabled, false);
});
