// Local synthetic-data trial only. No production database path or migration.
import { closeSync, lstatSync, mkdtempSync, openSync, readFileSync, realpathSync,
  rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

const previewRoot = fileURLToPath(new URL("../outputs/customer_storefront_preview", import.meta.url));
const trialRoot = join(previewRoot, "survey_persistence_trial");
const applicationId = 0x50535451;
const version = 1;
const sqliteReadOnlyRollback = 776;
const recoveryFileLimit = 16 * 1024 * 1024; // Bound the in-memory copies for the synthetic trial.
const rollbackMagic = Buffer.from("d9d505f920a163d7", "hex");
const answerSchema = `CREATE TABLE survey_answers (
  id TEXT PRIMARY KEY NOT NULL,
  version INTEGER NOT NULL,
  submitted_date TEXT NOT NULL,
  answer TEXT NOT NULL
) STRICT`;
const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u;
const beijingDate = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Shanghai", calendar: "gregory", numberingSystem: "latn",
  year: "numeric", month: "2-digit", day: "2-digit"
});

function ordinaryFile(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile() || stat.nlink !== 1 || realpathSync(path) !== path) {
    throw new Error("试验库及其附属文件必须是独立的普通文件。");
  }
  return true;
}

function trialPath(databasePath) {
  if (typeof databasePath !== "string" || !databasePath) throw new Error("请指定独立的问卷试验库文件。");
  const path = resolve(databasePath);
  const parent = dirname(path);
  const temp = realpathSync(tmpdir());
  const tempTrial = dirname(parent) === temp && /^petstar-survey-trial-[a-z0-9]{6}$/iu.test(basename(parent));
  if (!(tempTrial || parent === trialRoot) || !/^[a-z0-9][a-z0-9_-]*\.(?:sqlite3?|db)$/iu.test(basename(path))
    || !lstatSync(parent).isDirectory() || realpathSync(parent) !== parent) {
    throw new Error("仅允许已建好的独立本机问卷试验目录。");
  }
  return path;
}

function isDateOnly(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function submittedDate(receivedAt) {
  if (!(receivedAt instanceof Date) || !Number.isFinite(receivedAt.getTime())) throw new Error("提交时间无效。");
  const parts = Object.fromEntries(beijingDate.formatToParts(receivedAt).map(({ type, value }) => [type, value]));
  const day = `${parts.year.padStart(4, "0")}-${parts.month}-${parts.day}`;
  if (!isDateOnly(day)) throw new Error("提交日期无效。");
  return day;
}

function answerFields({ pet, brand, brandUnknown, awareness, channel, suggestion }) {
  if (![pet, brand, channel, suggestion].every(value => typeof value === "string")
    || typeof brandUnknown !== "boolean" || !Array.isArray(awareness)
    || !awareness.every(value => typeof value === "string")) {
    throw new Error("试验库仅接受已规范化的答卷。");
  }
  // Preserve the canonical field order regardless of how an internal caller constructs the object.
  return { pet, brand, brandUnknown, awareness, channel, suggestion };
}

function checkIdentity(db) {
  if (db.prepare("PRAGMA application_id").get().application_id !== applicationId
    || db.prepare("PRAGMA user_version").get().user_version !== version) {
    throw new Error("不是当前版本的问卷试验库，不初始化或迁移原文件。");
  }
  // The application marker is not sufficient to establish that this is a survey database.
  const tables = db.prepare("SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL").all();
  const normalize = sql => sql.replace(/\s+/gu, " ");
  if (tables.length !== 1 || normalize(tables[0].sql) !== normalize(answerSchema)) {
    throw new Error("问卷试验库结构不匹配，不修改原文件。");
  }
}

function readRecoveryPair(path) {
  const journal = path + "-journal";
  const paths = [path, journal];
  if (trialPath(path) !== path || !paths.every(ordinaryFile)
    || ordinaryFile(path + "-wal") || ordinaryFile(path + "-shm")) {
    throw new Error("问卷试验库的恢复文件缺失或不符合要求，不修改原文件。");
  }
  return paths.map(file => {
    const { dev, ino, size } = lstatSync(file, { bigint: true });
    if (size > recoveryFileLimit) throw new Error("问卷试验库的恢复文件超限，不修改原文件。");
    return { dev, ino, bytes: readFileSync(file) };
  });
}

function validateRollback(path, options) {
  // The existing read-only connection has already returned SQLITE_READONLY_ROLLBACK.
  const pair = readRecoveryPair(path);
  const [{ bytes: header }, { bytes: journal }] = pair;
  if (header.length < 100 || header.toString("latin1", 0, 16) !== "SQLite format 3\0"
    || header[18] !== 1 || header[19] !== 1
    || header.readUInt32BE(60) !== version || header.readUInt32BE(68) !== applicationId) {
    throw new Error("不是可验证的问卷试验库，不修改原文件。");
  }
  // A super-journal reference ends with the same magic as the header. Never let the
  // writable probe interpret such an external path, even in our scratch directory.
  if (journal.length < 512 || !journal.subarray(0, 8).equals(rollbackMagic)
    || journal.subarray(-8).equals(rollbackMagic)) {
    throw new Error("仅恢复问卷试验库的单库回滚日志，不修改原文件。");
  }

  // SQLite can change a database while opening it, before we can query its schema.
  // Recover an isolated copy first, and do not reuse or replace the original pair.
  const scratch = mkdtempSync(join(realpathSync(tmpdir()), "petstar-survey-check-"));
  const copy = join(scratch, "probe.sqlite");
  const files = [copy, copy + "-journal"];
  try {
    files.forEach((file, i) => writeFileSync(file, pair[i].bytes, { flag: "wx", mode: 0o600 }));
    const probe = new DatabaseSync(copy, options);
    try {
      checkIdentity(probe);
      if (probe.prepare("PRAGMA integrity_check").get().integrity_check !== "ok") {
        throw new Error("问卷试验库未通过恢复校验，不修改原文件。");
      }
    } finally { probe.close(); }
  } finally {
    // Only artifacts created in this call's fresh directory. Never clean up the caller's files.
    for (const file of files) if (ordinaryFile(file)) unlinkSync(file);
    rmdirSync(scratch);
  }
  // These checks are for private synthetic directories, not isolation from another
  // user or process with write access to the directory.
  if (!readRecoveryPair(path).every(({ dev, ino, bytes }, i) =>
    dev === pair[i].dev && ino === pair[i].ino && bytes.equals(pair[i].bytes))) {
    throw new Error("问卷试验库在校验期间有变化，请重试；未执行恢复。");
  }
}

export function openSurveyTrialStore(databasePath, { readOnly = false } = {}) {
  const path = trialPath(databasePath);
  const fresh = !ordinaryFile(path);
  // SQLite may open these itself during recovery. Never follow a link or adopt orphaned files.
  for (const suffix of ["-journal", "-wal", "-shm"]) {
    if (ordinaryFile(path + suffix) && fresh) throw new Error("试验库缺失但存在附属文件，不初始化。");
  }
  if (fresh && !readOnly) closeSync(openSync(path, "wx", 0o600));

  // Verify identity read-only before using an existing file in writable mode. In particular, do not
  // initialize or change an empty file, foreign database or previous schema that we did not create.
  const options = { timeout: 750 };
  if (!readOnly && !fresh) {
    const probe = new DatabaseSync(path, { ...options, readOnly: true });
    let needsRollback = false;
    try { checkIdentity(probe); }
    catch (error) {
      if (error.code !== "ERR_SQLITE_ERROR" || error.errcode !== sqliteReadOnlyRollback) throw error;
      needsRollback = true;
    } finally { probe.close(); }
    if (needsRollback) validateRollback(path, options);
  }

  const db = new DatabaseSync(path, { ...options, readOnly });
  try {
    if (fresh && !readOnly) {
      db.exec(`BEGIN;
        ${answerSchema};
        PRAGMA application_id = ${applicationId};
        PRAGMA user_version = ${version};
        COMMIT;`);
    }
    checkIdentity(db);
    const list = db.prepare(`SELECT submitted_date AS submittedDate, version, answer
      FROM survey_answers WHERE submitted_date BETWEEN ? AND ? ORDER BY submitted_date, rowid`);
    const insert = readOnly ? null : db.prepare(`INSERT INTO survey_answers (id, version, submitted_date, answer)
      VALUES (?, ?, ?, ?) ON CONFLICT(id) DO NOTHING`);
    const find = readOnly ? null : db.prepare("SELECT answer FROM survey_answers WHERE id = ?");
    return {
      record(id, data, receivedAt = new Date()) {
        if (!insert) throw new Error("问卷试验库以只读方式打开。");
        if (typeof id !== "string" || !uuidV4.test(id)) throw new Error("答卷去重标识无效。");
        const packed = JSON.stringify(answerFields(data));
        // The unique key and single-statement commit serialize writers across processes. Existing
        // answers cannot be changed by this API, so comparing after a no-op cannot race an update.
        if (insert.run(id, version, submittedDate(receivedAt), packed).changes === 1) return "created";
        const previous = find.get(id);
        if (!previous) throw new Error("未能核实已保存的答卷。");
        return previous.answer === packed ? "duplicate" : "conflict";
      },
      list(from, to) {
        if (!isDateOnly(from) || !isDateOnly(to) || from > to) throw new Error("请输入有效的北京时间日期范围。");
        return list.all(from, to).map(row => ({
          submittedDate: row.submittedDate, version: row.version, ...answerFields(JSON.parse(row.answer))
        }));
      },
      close: () => db.close()
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
