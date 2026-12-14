// Local synthetic trial only. Never expose the reader through preview.mjs.
import { randomUUID } from "node:crypto";
import { readdirSync, lstatSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { openSurveyTrialStore } from "../survey_store.mjs";
import guard from "../miniprogram/need_guard.js";

const folder = new URL("../../outputs/customer_storefront_preview/survey_persistence_trial/", import.meta.url);
const namePattern = /^wish-demo-[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\.sqlite$/u;
const reviewed = [
  { kind: "mini", brand: "", wish: "想要小包装三文鱼冻干。", pets: [], goods: [], priority: "" },
  { kind: "quick", brand: "", wish: "想要大号封闭猫砂盆。", pets: [], goods: [], priority: "" },
  { kind: "survey", brand: "虚构品牌甲", wish: "鸡肉味猫条 15g × 10，想要独立小包装。",
    pets: ["猫"], goods: ["零食"], priority: "品质" }
];

export function demoBatch() {
  const path = fileURLToPath(new URL("wish-demo-" + randomUUID() + ".sqlite", folder));
  // Keys are independent of client IDs. Only the test driver can create this mapping.
  const keys = new Map();
  const forms = reviewed.map(row => {
    const id = randomUUID();
    keys.set(id, { key: randomUUID(), row });
    return { ...structuredClone(row), id };
  });
  return { path, forms, writer(store) {
    return ({ id, ...answer }) => {
      const approved = keys.get(id);
      if (!approved || guard.containsContact(answer.wish) || guard.containsContact(answer.brand)
          || Object.keys(answer).length !== Object.keys(approved.row).length
          || !Object.entries(approved.row).every(([field, value]) =>
            JSON.stringify(value) === JSON.stringify(answer[field]))) return "rejected";
      return store.record(approved.key, { pet: "", brand: approved.row.brand, brandUnknown: false,
        awareness: [], channel: approved.row.kind, suggestion: approved.row.wish });
    };
  }};
}

export function readWishes(path, from = "0001-01-01", to = "9999-12-31") {
  const owner = openSurveyTrialStore(path, { readOnly: true });
  try {
    return owner.list(from, to).map(({ submittedDate, channel, brand, suggestion }) => {
      if (!/^\d{4}-\d\d-\d\d$/u.test(submittedDate)
          || !reviewed.some(row => row.kind === channel && row.brand === brand && row.wish === suggestion))
        throw new Error("存在未经核验的内容，已停止显示。");
      const source = { quick: "快速求购", survey: "需求表", mini: "小程序心愿" }[channel];
      return { date: submittedDate, source, brand, wish: suggestion };
    });
  } finally { owner.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!process.stdout.isTTY || !process.stdin.isTTY) throw new Error("请在店主本机交互终端查看，不支持重定向。");
  const args = process.argv.slice(2);
  if (![0, 2].includes(args.length)) throw new Error("请同时指定起止日期 YYYY-MM-DD，或直接查看全部。");
  const latest = readdirSync(folder).filter(name => namePattern.test(name))
    .map(name => fileURLToPath(new URL(name, folder)))
    .sort((a, b) => lstatSync(b).mtimeMs - lstatSync(a).mtimeMs)[0];
  if (!latest) throw new Error("尚无合成演练记录，请先运行 trial_owner_wishes.mjs。");
  const rows = readWishes(latest, ...args);
  console.log("最近一次本机合成演练 · " + rows.length + " 条（不含真实顾客资料）");
  for (const row of rows) console.log([row.date, row.source, row.brand, row.wish].filter(Boolean).join(" · "));
}
