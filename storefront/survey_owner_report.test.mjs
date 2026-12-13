import assert from "node:assert/strict";
import { resolve } from "node:path";
import test from "node:test";
import { formatOwnerCsv, formatOwnerSummary, parseOwnerReportArgs, runSurveyOwnerReport } from "./survey_owner_report.mjs";

const from = "2026-12-10";
const to = "2026-12-11";
const testPath = "synthetic-only.sqlite";
const args = ["--db", testPath, "--from", from, "--to", to];
const answer = {
  submittedDate: from, version: 1, pet: "both", brand: "示例猫粮🐾", brandUnknown: false,
  awareness: ["meituan", "gift", "jd"], channel: "jd", suggestion: "模拟建议",
  id: "synthetic-internal-id", ip: "synthetic-address", databasePath: "synthetic-internal-path",
};
const unknown = {
  ...answer, submittedDate: to, pet: "other", brand: "", brandUnknown: true,
  awareness: ["none"], channel: "other", suggestion: "",
};

// Independent wire check: every value is quoted; only outside quotes can a delimiter end the cell.
function readCsv(output) {
  assert.equal(output[0], "\uFEFF");
  const cells = /"((?:[^"]|"")*)"(,|\r\n)/gy;
  const records = [];
  let record = [];
  for (let offset = 1; offset < output.length;) {
    cells.lastIndex = offset;
    const match = cells.exec(output);
    assert.ok(match, `invalid CSV cell at offset ${offset}`);
    offset = cells.lastIndex;
    record.push(match[1].replaceAll('""', '"'));
    if (match[2] === "\r\n") {
      records.push(record);
      record = [];
    }
  }
  assert.equal(record.length, 0);
  return records;
}

function memoryIo() {
  const io = { out: "", err: "" };
  io.stdout = { write: chunk => { io.out += chunk; } };
  io.stderr = { write: chunk => { io.err += chunk; } };
  return io;
}

test("summary counts each awareness selection per person and shows zero and none separately", () => {
  const extra = { ...answer, channel: "offline", awareness: ["gift", "taobao", "gift"] };
  const summary = formatOwnerSummary([answer, unknown, extra], from, to);
  assert.match(summary, /北京时间，含首尾/);
  assert.match(summary, /答卷数：3 份/);
  for (const [label, count] of [["美团", 0], ["淘宝闪购", 0], ["京东外卖", 1], ["线下", 1], ["其他", 1],
    ["美团下单", 1], ["淘宝闪购下单", 1], ["京东外卖下单", 1], ["随单赠礼", 2], ["线下自助购买", 0], ["以上都不知道", 1]]) {
    assert.match(summary, new RegExp(`^  ${label}：${count} 人$`, "m"));
  }
  assert.match(summary, /每项以 3 份答卷为分母，人数不相加/);
  assert.doesNotMatch(summary, /示例猫粮|模拟建议|synthetic-/);
});

test("CSV preserves Unicode, embedded quotes, comma and newlines without making extra cells or records", () => {
  const tricky = { ...answer, brand: '示例🐾,"小猫"', suggestion: '首行\r\n次行",\n=合成' };
  const output = formatOwnerCsv([tricky, unknown], { includeSuggestions: true });
  const utf8 = Buffer.from(output, "utf8");
  assert.deepEqual([...utf8.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  const records = readCsv(utf8.toString("utf8"));
  assert.deepEqual(records.map(row => row.length), [8, 8, 8]);
  assert.deepEqual(records[1], [from, "1", "猫和狗", tricky.brand, "否", "美团下单、随单赠礼、京东外卖下单", "京东外卖", tricky.suggestion]);
  assert.deepEqual(records[2], [to, "1", "其他宠物", "", "是", "以上都不知道", "其他", ""]);
  assert.doesNotMatch(output, /synthetic-internal/);
  const noSuggestion = readCsv(formatOwnerCsv([tricky]));
  assert.deepEqual(noSuggestion[0], ["提交日期（北京时间）", "问卷版本", "宠物类型", "粮食品牌", "品牌不确定或暂无固定品牌", "知晓服务", "常买平台"]);
  assert.deepEqual(noSuggestion[1], records[1].slice(0, -1));
});

test("both free text columns are literal even for full-width, padded or separator-like input", () => {
  const risky = ["=1+1", "+1", "-1", "@A1", "＝1", "＋1", "－1", "＠A1", "−1",
    " \u00a0\u3000\u200b\uFEFF\t＠A1", " \r\n=1", "\t合成", " \r合成", "\n合成",
    '=1", "=2\r\n其他'];
  const safe = ["合成＠值", "猫粮=示例", '中文，"两列"'];
  const rows = [...risky, ...safe].map(value => ({ ...answer, brand: value, suggestion: value }));
  const records = readCsv(formatOwnerCsv(rows, { includeSuggestions: true }));
  assert.equal(records.length, rows.length + 1);
  for (const [index, value] of [...risky, ...safe].entries()) {
    const row = records[index + 1];
    const escaped = index < risky.length ? `'${value}` : value;
    assert.equal(row.length, 8);
    assert.equal(row[3], escaped);
    assert.equal(row[7], escaped);
  }
});

test("requires an explicit valid inclusive range and rejects ambiguous or unsupported arguments", () => {
  assert.deepEqual(parseOwnerReportArgs(["--help"]), { help: true });
  assert.deepEqual(parseOwnerReportArgs(args), {
    databasePath: resolve(testPath), from, to, csv: false, includeSuggestions: false,
  });
  assert.equal(parseOwnerReportArgs(["--db", testPath, "--from=2028-02-29", "--to=2028-02-29"]).to, "2028-02-29");
  for (const invalid of [[], ["--from", from, "--to", to], args.slice(0, -1),
    [...args, "--include-suggestions"], [...args, "--csv", "--csv"], [...args, "--csv=false"],
    [...args, "--help"], [...args, "--output", "unexpected.csv"], [...args, "--to", to],
    ["--db", " ", "--from", from, "--to", to],
    ...["2026-2-01", "2026-02-29", "2026-11-31", "0000-12-10", `${from}\n`, "2026-12-12"].map(value =>
      ["--db", testPath, "--from", value, "--to", to])]) {
    assert.throws(() => parseOwnerReportArgs(invalid));
  }
});

test("CLI opens the agreed read-only store, includes both Beijing dates, and closes before stdout", async () => {
  for (const flags of [[], ["--csv"], ["--csv", "--include-suggestions"]]) {
    const io = memoryIo();
    const calls = [];
    const openStore = (path, options) => {
      calls.push(["open", path, options]);
      return {
        list: (first, last) => { calls.push(["list", first, last]); return [answer, unknown]; },
        close: () => { assert.equal(io.out, ""); calls.push(["close"]); },
      };
    };
    assert.equal(await runSurveyOwnerReport([...args, ...flags], { ...io, openStore }), 0);
    assert.deepEqual(calls, [["open", resolve(testPath), { readOnly: true }], ["list", from, to], ["close"]]);
    assert.equal(io.err, "");
    if (flags.length) {
      const records = readCsv(io.out);
      assert.equal(records.length, 3);
      assert.deepEqual(records.slice(1).map(record => record[0]), [from, to]);
      assert.equal(records[0].includes("建议"), flags.length === 2);
    } else {
      assert.match(io.out, /答卷数：2 份/);
    }
  }
});

test("an empty date range result is successful: zero counts or only a CSV header", async () => {
  for (const flags of [[], ["--csv"]]) {
    const io = memoryIo();
    const openStore = () => ({ list: () => [], close() {} });
    assert.equal(await runSurveyOwnerReport([...args, ...flags], { ...io, openStore }), 0);
    assert.equal(io.err, "");
    if (flags.length) assert.equal(readCsv(io.out).length, 1);
    else {
      assert.match(io.out, /答卷数：0 份/);
      assert.match(io.out, /以上都不知道：0 人/);
      assert.equal(io.out.match(/：0 人/g).length, 11);
    }
  }
});

test("help or invalid parameters never open a store or leak their values", async () => {
  const io = memoryIo();
  let opened = false;
  const openStore = () => { opened = true; };
  assert.equal(await runSurveyOwnerReport([...args, "--private-value"], { ...io, openStore }), 2);
  assert.equal(io.out, "");
  assert.match(io.err, /参数无效/);
  assert.doesNotMatch(io.err, /synthetic-only|private-value/);
  assert.equal(await runSurveyOwnerReport(["-h"], { ...io, openStore }), 0);
  assert.match(io.out, /包含两端/);
  assert.equal(opened, false);
});

test("read, range, rendering and close failures cannot emit partial detail or raw error text", async () => {
  for (const failure of ["open", "read", "out-of-range", "bad-option", "close"]) {
    const io = memoryIo();
    let closed = false;
    const openStore = () => {
      if (failure === "open") throw new Error("synthetic-internal-path");
      return {
        list() {
          if (failure === "read") throw new Error("synthetic-internal-path");
          if (failure === "out-of-range") return [{ ...answer, submittedDate: "2026-12-12" }];
          if (failure === "bad-option") return [{ ...answer, channel: "synthetic-internal-path" }];
          return [answer];
        },
        close() {
          closed = true;
          if (failure === "close") throw new Error("synthetic-internal-path");
        },
      };
    };
    assert.equal(await runSurveyOwnerReport([...args, "--csv"], { ...io, openStore }), 1);
    assert.equal(closed, failure !== "open");
    assert.equal(io.out, "");
    assert.match(io.err, /无法生成问卷报告/);
    assert.doesNotMatch(io.err, /synthetic-internal-path|模拟建议/);
  }
});
