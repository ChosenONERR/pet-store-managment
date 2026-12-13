import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmdirSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { backup, DatabaseSync } from "node:sqlite";
import test from "node:test";
import { startSurveyPreview } from "./survey_preview.mjs";
import { openSurveyTrialStore } from "./survey_store.mjs";

// Deliberately no store catalog, credentials, or customer data in this portable server drill.
const catalog = Buffer.from(`<!doctype html><meta name="robots" content="noindex, nofollow">
<title>Synthetic catalog</title><script>globalThis.StorefrontSnapshot = {};</script>`);

test("loopback HTTP exposes the customer routes but not existing private survey files", { timeout: 15000 }, async () => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), "petstar-survey-trial-"));
  const [dbPath, journal, backupPath, exportPath] = ["answers.sqlite", "answers.sqlite-journal", "backup.sqlite", "owner-export.csv"]
    .map(name => join(dir, name));
  const answer = { id: randomUUID(), pet: "cat", brand: "Synthetic brand", brandUnknown: false,
    awareness: ["gift"], channel: "jd", suggestion: `synthetic-detail-${randomUUID()}` };
  const csvMarker = `synthetic-export-${randomUUID()}`;
  let store, server, journalWriter;
  try {
    store = openSurveyTrialStore(dbPath);
    const preview = await startSurveyPreview(catalog, 0, { trialStore: store });
    server = preview.server;
    assert.equal(server.address().address, "127.0.0.1");
    const request = async (path, options) => {
      const response = await fetch(preview.url + path, { signal: AbortSignal.timeout(5000), ...options });
      const text = await response.text();
      for (const marker of [answer.id, answer.suggestion, csvMarker, "SQLite format 3"]) {
        assert.equal(text.includes(marker), false, `private data in response to ${path}`);
      }
      assert.equal(response.headers.get("cache-control"), "no-store");
      return { status: response.status, text };
    };

    const post = value => request("/api/survey", {
      method: "POST", headers: { Origin: preview.url, "Content-Type": "application/json" },
      body: JSON.stringify(value)
    });
    assert.deepEqual(await post(answer), { status: 201, text: '{"ok":true}' });
    assert.deepEqual(await post(answer), { status: 200, text: '{"ok":true}' });
    assert.equal((await post({ ...answer, channel: "offline" })).status, 409);

    const source = new DatabaseSync(dbPath, { readOnly: true });
    try { await backup(source, backupPath); } finally { source.close(); }
    writeFileSync(exportPath, `suggestion\n${csvMarker}\n`, { flag: "wx", mode: 0o600 });
    // Keep a real SQLite rollback journal present during the HTTP checks.
    journalWriter = new DatabaseSync(dbPath);
    journalWriter.exec("BEGIN IMMEDIATE; DELETE FROM survey_answers");
    for (const file of [dbPath, journal, backupPath, exportPath]) assert.ok(statSync(file).size > 0);

    for (const path of ["/", "/catalog", "/survey", "/survey.css", "/tokens.css", "/survey.js"]) {
      assert.equal((await request(path)).status, 200, path);
    }
    assert.equal((await request("/catalog")).text, catalog.toString("utf8"));
    for (const path of ["/answers.sqlite", "/answers.sqlite-journal", "/backup.sqlite", "/owner-export.csv",
      "/api/survey/responses", "/api/survey/export", "/admin", "/survey_owner_report.mjs"]) {
      for (const method of ["GET", "HEAD"]) assert.equal((await request(path, { method })).status, 404, path);
    }
    assert.equal((await request("/api/survey")).status, 405);
    journalWriter.exec("ROLLBACK");
    const rows = store.list("2000-01-01", "2099-12-31");
    assert.equal(rows.length, 1);
    assert.equal(rows[0].suggestion, answer.suggestion);
  } finally {
    try { if (server) await new Promise(resolve => server.close(resolve)); }
    finally {
      journalWriter?.close();
      store?.close();
      for (const file of [dbPath, journal, backupPath, exportPath]) if (existsSync(file)) unlinkSync(file);
      rmdirSync(dir);
    }
  }
});
