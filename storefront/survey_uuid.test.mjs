import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("./survey.js", import.meta.url), "utf8");

function loadSurvey(crypto, responses = []) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) {
      elements.set(id, {
        disabled: ["survey-fields", "send-survey"].includes(id),
        hidden: id === "receipt",
        textContent: "",
        dataset: {},
        events: {},
        addEventListener(type, handler) { this.events[type] = handler; },
        setAttribute() {},
        removeAttribute() {},
        focus() {},
        replaceChildren() {}
      });
    }
    return elements.get(id);
  };
  const form = element("survey-form");
  form.querySelectorAll = () => [element("awareness-gift")];
  form.reset = () => {};
  element("food-brand").value = "Synthetic brand";
  element("suggestion").value = "Synthetic suggestion";

  const requests = [];
  runInNewContext(source, {
    crypto,
    document: { getElementById: element, createElement: () => ({}) },
    FormData: class {
      get(name) { return { pet: "cat", channel: "jd" }[name]; }
      getAll() { return ["gift"]; }
    },
    AbortController,
    setTimeout,
    clearTimeout,
    async fetch(path, { method, body }) {
      requests.push({ path, method, body });
      const response = responses.shift() ?? 200;
      if (response instanceof Error) throw response;
      return { status: response, ok: response === 200, json: async () => ({ ok: true }) };
    }
  }, { filename: "survey.js" });
  return {
    element,
    requests,
    submit: () => form.events.submit({ preventDefault() {} })
  };
}

test("prefers native randomUUID when exposed", async () => {
  const nativeId = "01234567-89ab-4def-8123-456789abcdef";
  let nativeCalls = 0;
  let fallbackCalls = 0;
  const crypto = {
    randomUUID() {
      assert.equal(this, crypto);
      nativeCalls++;
      return nativeId;
    },
    getRandomValues() { fallbackCalls++; }
  };
  const survey = loadSurvey(crypto);
  assert.equal(survey.element("survey-fields").disabled, false);
  assert.equal(survey.element("send-survey").disabled, false);
  await survey.submit();
  assert.equal(nativeCalls, 1);
  assert.equal(fallbackCalls, 0);
  assert.equal(JSON.parse(survey.requests[0].body).id, nativeId);
});

test("HTTP Web Crypto fallback emits v4 and retries the identical submission after a lost receipt", async () => {
  let randomCalls = 0;
  const crypto = {
    getRandomValues(bytes) {
      assert.equal(this, crypto);
      assert.equal(Object.prototype.toString.call(bytes), "[object Uint8Array]");
      assert.equal(bytes.length, 16);
      randomCalls++;
      bytes.set(Buffer.from("001122334455e677f899aabbccddeeff", "hex"));
      return bytes;
    }
  };
  const survey = loadSurvey(crypto, [new Error("Synthetic lost response"), 200]);
  assert.equal(survey.element("survey-fields").disabled, false);
  assert.equal(survey.element("send-survey").disabled, false);
  await survey.submit();
  assert.equal(survey.requests[0].path, "/api/survey");
  assert.equal(survey.requests[0].method, "POST");
  assert.equal(JSON.parse(survey.requests[0].body).id, "00112233-4455-4677-b899-aabbccddeeff");
  assert.equal(survey.element("survey-fields").disabled, true);
  assert.equal(survey.element("send-survey").disabled, false);
  assert.equal(survey.element("survey-status").dataset.error, "true");
  survey.element("suggestion").value = "A retry must not recollect fields";
  await survey.submit();
  assert.deepEqual(survey.requests, [survey.requests[0], survey.requests[0]]);
  assert.equal(randomCalls, 1);
  assert.equal(survey.element("receipt").hidden, false);
});

test("keeps submission disabled when neither Web Crypto method is callable", async () => {
  for (const crypto of [undefined, {}, { randomUUID: true, getRandomValues: true }]) {
    const survey = loadSurvey(crypto);
    assert.equal(survey.element("survey-fields").disabled, true);
    assert.equal(survey.element("send-survey").disabled, true);
    assert.equal(survey.element("survey-status").dataset.error, "true");
    await survey.submit();
    assert.deepEqual(survey.requests, []);
  }
});

test("fails closed if the available random generator throws", async () => {
  const survey = loadSurvey({ getRandomValues() { throw new Error("Synthetic crypto failure"); } });
  assert.equal(survey.element("send-survey").disabled, false);
  await survey.submit();
  assert.equal(survey.element("survey-fields").disabled, true);
  assert.equal(survey.element("send-survey").disabled, true);
  assert.equal(survey.element("survey-status").dataset.error, "true");
  assert.deepEqual(survey.requests, []);
});
