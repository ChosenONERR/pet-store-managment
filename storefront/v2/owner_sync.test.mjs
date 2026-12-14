import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dailySync, synchronize } from "./owner_sync.mjs";

test("daily replay reads the first result; owner messages use a separate slot", async () => {
  const { deps, state, run } = await fixture();
  assert.equal((await dailySync(deps)).status, "checked");
  assert.equal((await dailySync(deps)).reused, true);
  assert.equal(state.calls, 1);
  assert.equal((await run("a")).status, "checked");
  assert.equal(state.calls, 2);
});

test("failed scheduled export cannot be automatically resubmitted", async () => {
  const { deps, state } = await fixture();
  deps.submit = async () => { state.calls++; throw new Error("lost"); };
  assert.equal((await dailySync(deps)).status, "failed");
  assert.equal((await dailySync(deps)).status, "failed");
  assert.equal(state.calls, 1);
});

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "petstar-v2-trial-"));
  const digest = "e".repeat(64);
  const evidence = { same_store: true, single_new: true, task_fingerprint: digest,
    submission_fingerprint: digest, scope: "unknown", page_products: 1, dialog_products: 1 };
  const state = { calls: 0, evidence, issue: 0, prior: null, complete: true, affected: 0 };
  const deps = {
    dir,
    submit: async () => { state.calls++; return { catalogEvidence: evidence }; },
    read: async (day, task, prior) => {
      state.prior = prior;
      return { report: { day, products: 1, specs: 2, historyMatched: true, submissionMatched: true,
        scopeConfirmed: false, coverageVerified: state.complete, comparison: { complete: true, galleryIssues: {} },
        offers: { affected: state.affected }, galleries: { retry: state.issue }, membershipIssues: 0 },
        preview: { snapshot: { date: day }, skuParents: { a: digest, b: digest }, galleryCache: {} } };
    },
    project: async () => ({ catalog: { list: () => ({ total: 1 }), unknownPrices: [], variantSummary: { ambiguous: 0 } } }),
    verify: () => ({ pictured: 1, missingOptions: 0 })
  };
  return { state, deps, run: n => synchronize(n.repeat(64), deps),
    checked: async () => JSON.parse(await readFile(join(dir, "owner_checked.json"))) };
}

test("same message races and retries submit only once, even with a lost response", async () => {
  const { state, run, deps } = await fixture();
  deps.submit = async () => { state.calls++; throw new Error("lost"); };
  assert.deepEqual((await Promise.all([run("a"), run("a")])).map(r => r.status).sort(), ["duplicate", "failed"]);
  assert.equal((await run("a")).status, "duplicate");
  assert.equal(state.calls, 1);
});

test("full independent coverage, cache-only reuse, no promotion on partial images or mismatches", async () => {
  const { state, run, checked } = await fixture();
  assert.equal((await run("a")).status, "checked");
  const good = await checked();
  state.issue = 1;
  assert.equal((await run("b")).status, "review");
  assert.deepEqual(Object.keys(state.prior).sort(), ["galleryCache", "skuParents"]);
  state.issue = 0;
  state.complete = false;
  assert.equal((await run("c")).status, "failed");
  state.complete = true;
  state.affected = 1;
  assert.equal((await run("d")).status, "failed");
  state.affected = 0;
  state.evidence.submission_fingerprint = null;
  assert.equal((await run("e")).status, "failed");
  assert.deepEqual(await checked(), good);
  assert.equal(state.calls, 5);
});
