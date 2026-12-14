// Local, ephemeral HTTP loopback and in-process mini trial. Fixed samples only.
import { mkdtempSync, realpathSync, readFileSync, writeFileSync } from "node:fs";
import { backup, DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { openSurveyTrialStore } from "../survey_store.mjs";
import { demoBatch, readWishes } from "./owner_wishes.mjs";
import { startStorefrontV2 } from "./preview.mjs";
import sample from "../miniprogram/sample.js";

const batch = demoBatch();
const [mini, quick, survey] = batch.forms;
if (process.argv.includes("--temporary"))
  batch.path = join(mkdtempSync(join(realpathSync(tmpdir()), "petstar-survey-trial-")), "demo.sqlite");
for (const expected of [201, 200]) {
  const store = openSurveyTrialStore(batch.path);
  try {
    const { server, url, ownerSummary, tryMini } = await startStorefrontV2({
      list: sample.list, detail: sample.find, media: () => null
    }, { recordFixture: batch.writer(store) });
    try {
      async function submit(body) {
        const response = await fetch(url + "/api/survey", {
          method: "POST", headers: { "Content-Type": "application/json", Origin: url },
          body: JSON.stringify(body), signal: AbortSignal.timeout(5000)
        });
        assert.equal((await response.text()).includes(body.wish), false);
        return response.status;
      }
      assert.equal(await submit({ ...quick, id: randomUUID() }), 422);
      assert.equal(await submit({ ...quick, wish: "未审核内容" }), 422);
      assert.equal(await submit({ ...survey, brand: "微信:sample_id" }), 422);
      assert.equal(await submit({ ...survey, reviewed: true }), 400);
      assert.equal(await submit(mini), 400);
      assert.equal(await submit({ ...mini, kind: "quick" }), 422);
      assert.equal(tryMini(mini.id, mini.wish, false), 422);
      assert.equal(tryMini(mini.id, "微信：sample_id", true), 422);
      assert.equal(tryMini(mini.id, "非预审样本", true), 422);
      assert.equal(ownerSummary().total, 0);
      assert.equal(tryMini(mini.id, mini.wish, true), expected);
      assert.equal(tryMini(mini.id, mini.wish, true), 200);
      assert.equal(tryMini(mini.id, "另一条", true), 409);
      assert.equal(await submit(quick), expected);
      assert.equal(await submit(survey), expected);
      assert.equal(await submit(quick), 200);
      assert.equal(await submit({ ...quick, wish: "不同内容" }), 409);
      assert.equal(ownerSummary().total, 3);
      assert.deepEqual(ownerSummary().sources, { quick: 1, mini: 1, survey: 1 });
      for (const route of ["/api/wishes", "/api/owner", "/owner_wishes.mjs"]) {
        assert.equal((await fetch(url + route)).status, 404);
      }
    } finally {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    }
  } finally { store.close(); }
}

const rows = readWishes(batch.path);
assert.equal(rows.length, 3);
assert.equal(rows.find(row => row.wish === mini.wish)?.source, "小程序心愿");
assert.equal(readWishes(batch.path, "2000-01-01", "2000-01-02").length, 0);
assert.equal(readWishes(batch.path, rows[0].date, rows.at(-1).date).length, 3);
assert.throws(() => readWishes(batch.path, "2026-02-30", "2026-03-01"));
for (const form of batch.forms) {
  assert.ok(rows.some(row => row.brand === form.brand && row.wish === form.wish));
  assert.ok(!JSON.stringify(rows).includes(form.id));
}
const owner = openSurveyTrialStore(batch.path, { readOnly: true });
try { assert.throws(() => owner.record(randomUUID(), {}), /只读/); }
finally { owner.close(); }
console.log("三类合成需求关库重开通过，重试不新增，店主只读，顾客端无查询入口。");

if (process.argv.includes("--temporary")) {
  const temp = () => mkdtempSync(join(realpathSync(tmpdir()), "petstar-survey-trial-"));
  const snapshot = join(temp(), "backup.sqlite");
  const restored = join(temp(), "restored.sqlite");
  const source = new DatabaseSync(batch.path, { readOnly: true });
  try { await backup(source, snapshot); } finally { source.close(); }
  const hash = data => createHash("sha256").update(data).digest("hex");
  const digest = hash(readFileSync(snapshot));
  const restore = bytes => {
    if (hash(bytes) !== digest) throw Error("备份损坏，未恢复");
    writeFileSync(restored, bytes, { flag: "wx", mode: 0o600 });
  };
  assert.throws(() => restore(readFileSync(snapshot).subarray(0, 512)), /备份损坏/);
  restore(readFileSync(snapshot));
  const copy = new DatabaseSync(restored, { readOnly: true });
  try { assert.equal(copy.prepare("PRAGMA integrity_check").get().integrity_check, "ok"); }
  finally { copy.close(); }
  assert.deepEqual(readWishes(restored), rows);
  const reopened = openSurveyTrialStore(restored);
  try {
    const retry = batch.writer(reopened);
    for (const form of batch.forms) assert.equal(retry(form), "duplicate");
  } finally { reopened.close(); }
  assert.deepEqual(readWishes(restored), rows);
  assert.deepEqual(readWishes(batch.path), rows);
  console.log("合成库独立备份恢复通过：损坏拒绝，日期、来源、品牌和心愿一致，原提交重试无新增。");
}
