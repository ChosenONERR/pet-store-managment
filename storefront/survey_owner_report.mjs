import { resolve } from "node:path";
import { parseArgs } from "node:util";

const PETS = new Map([
  ["cat", "猫"], ["dog", "狗"], ["both", "猫和狗"], ["other", "其他宠物"],
]);
const CHANNELS = new Map([
  ["meituan", "美团"], ["taobao", "淘宝闪购"], ["jd", "京东外卖"],
  ["offline", "线下"], ["other", "其他"],
]);
const SERVICES = new Map([
  ["meituan", "美团下单"], ["taobao", "淘宝闪购下单"], ["jd", "京东外卖下单"],
  ["gift", "随单赠礼"], ["selfShop", "线下自助购买"], ["none", "以上都不知道"],
]);
const USAGE = `用法：node storefront/survey_owner_report.mjs --db <本机问卷库> --from YYYY-MM-DD --to YYYY-MM-DD [--csv [--include-suggestions]]
起止日期按北京时间，包含两端。默认显示汇总；--csv 才向标准输出写明细，默认不含建议。
`;

function validDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/u.test(value) || value.length !== 10 || value.startsWith("0000")) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function parseOwnerReportArgs(args) {
  const { values, tokens } = parseArgs({ args, tokens: true, options: {
    db: { type: "string" }, from: { type: "string" }, to: { type: "string" },
    csv: { type: "boolean" }, "include-suggestions": { type: "boolean" },
    help: { type: "boolean", short: "h" },
  } });
  if (new Set(tokens.map(({ name }) => name)).size !== tokens.length || tokens.some(({ kind }) => kind !== "option")) {
    throw new Error("Invalid options");
  }
  if (values.help && tokens.length === 1) return { help: true };
  if (values.help || !values.db?.trim() || !validDate(values.from) || !validDate(values.to)
      || values.from > values.to || (values["include-suggestions"] && !values.csv)) {
    throw new Error("Invalid report arguments");
  }
  return { databasePath: resolve(values.db), from: values.from, to: values.to,
    csv: values.csv === true, includeSuggestions: values["include-suggestions"] === true };
}

function labelFor(labels, value) {
  if (!labels.has(value)) throw new Error("Unknown survey option");
  return labels.get(value);
}

export function formatOwnerSummary(rows, from, to) {
  const channels = new Map([...CHANNELS.keys()].map(key => [key, 0]));
  const services = new Map([...SERVICES.keys()].map(key => [key, 0]));
  for (const row of rows) {
    labelFor(CHANNELS, row.channel);
    channels.set(row.channel, channels.get(row.channel) + 1);
    for (const service of new Set(row.awareness)) {
      labelFor(SERVICES, service);
      services.set(service, services.get(service) + 1);
    }
  }
  const lines = [
    `日期范围（北京时间，含首尾）：${from} 至 ${to}`,
    `答卷数：${rows.length} 份`,
    "",
    "常买平台（单选）：",
    ...[...CHANNELS].map(([key, label]) => `  ${label}：${channels.get(key)} 人`),
    "",
    `服务知晓（多选；每项以 ${rows.length} 份答卷为分母，人数不相加）：`,
    ...[...SERVICES].map(([key, label]) => `  ${label}：${services.get(key)} 人`),
  ];
  return lines.join("\n") + "\n";
}

function csvCell(value) {
  const original = String(value);
  // Normalize for detection only: keep the user's Chinese text and punctuation intact.
  const normalized = original.normalize("NFKC");
  const canStartFormula = /^[\s\p{Cc}\p{Cf}]*[=+@\-\u2212]/u.test(normalized);
  const startsWithExcelControl = /^[\p{Zs}\p{Cf}]*[\t\r\n]/u.test(normalized);
  const literal = canStartFormula || startsWithExcelControl ? `'${original}` : original;
  return `"${literal.replaceAll('"', '""')}"`;
}

export function formatOwnerCsv(rows, { includeSuggestions = false } = {}) {
  const columns = ["提交日期（北京时间）", "问卷版本", "宠物类型", "粮食品牌", "品牌不确定或暂无固定品牌", "知晓服务", "常买平台"];
  if (includeSuggestions) columns.push("建议");
  const records = rows.map(row => {
    const fields = [row.submittedDate, row.version, labelFor(PETS, row.pet),
      row.brandUnknown ? "" : row.brand, row.brandUnknown ? "是" : "否",
      row.awareness.map(value => labelFor(SERVICES, value)).join("、"), labelFor(CHANNELS, row.channel)];
    if (includeSuggestions) fields.push(row.suggestion);
    return fields.map(csvCell).join(",");
  });
  return "\uFEFF" + [columns.map(csvCell).join(","), ...records].join("\r\n") + "\r\n";
}

async function loadTrialStore(databasePath, options) {
  const { openSurveyTrialStore } = await import("./survey_store.mjs");
  return openSurveyTrialStore(databasePath, options);
}

export async function runSurveyOwnerReport(args, {
  openStore = loadTrialStore, stdout = process.stdout, stderr = process.stderr,
} = {}) {
  let options;
  try {
    options = parseOwnerReportArgs(args);
  } catch {
    stderr.write("参数无效：须指定问卷库和有效起止日期；仅 CSV 模式允许包含建议。\n" + USAGE);
    return 2;
  }
  if (options.help) {
    stdout.write(USAGE);
    return 0;
  }

  let output;
  try {
    const store = await openStore(options.databasePath, { readOnly: true });
    try {
      const rows = await store.list(options.from, options.to);
      if (!Array.isArray(rows) || rows.some(row => !validDate(row.submittedDate)
          || row.submittedDate < options.from || row.submittedDate > options.to)) {
        throw new Error("Rows outside requested dates");
      }
      output = options.csv ? formatOwnerCsv(rows, options) : formatOwnerSummary(rows, options.from, options.to);
    } finally {
      await store.close();
    }
  } catch {
    // Errors from the store can carry file names or answer data; never echo them.
    stderr.write("无法生成问卷报告：请确认问卷库可由当前账号只读打开，并且答卷格式有效。\n");
    return 1;
  }
  stdout.write(output);
  return 0;
}

if (import.meta.main) process.exitCode = await runSurveyOwnerReport(process.argv.slice(2));
