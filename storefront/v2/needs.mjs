import { createHmac, randomBytes } from "node:crypto";

const options = (selection, allowed) => Array.isArray(selection)
  && new Set(selection).size === selection.length && selection.every(value => allowed.includes(value));

export function acceptNeed(text) {
  let raw;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || Object.keys(raw).length !== 7) return null;
  const { id, kind, pets, goods, brand, wish, priority } = raw;
  if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(id)
    || !["quick", "survey"].includes(kind)
    || typeof brand !== "string" || brand.length > 120 || typeof wish !== "string" || wish.length > 200
    || !options(pets, ["猫", "狗", "小宠", "其他"])
    || !options(goods, ["零食", "猫砂", "玩具", "营养品", "清洁用品", "其他"])
    || !["", "价格", "品质", "配送速度", "商品丰富度"].includes(priority)) return null;
  const extra = pets.length || goods.length || brand.trim() || priority;
  if (!(extra || wish.trim()) || (kind === "quick" && extra)) return null;
  return { id: id.toLowerCase(), kind, pets: pets.sort(), goods: goods.sort(), brand: brand.trim(), wish: wish.trim(), priority };
}

// Only these labels can leave the free-text analysis. A mention isn't a purchase.
const topics = [
  ["猫粮", /猫粮|猫主粮|猫咪主粮/], ["狗粮", /狗粮|犬粮|狗主粮|狗狗主粮/],
  ["猫条", /猫条/], ["狗条", /狗条|犬条/], ["罐头", /罐头|主食罐|零食罐/],
  ["冻干", /冻干/], ["猫砂", /猫砂(?!盆|铲)|豆腐砂|膨润土砂/],
  ["猫砂盆", /猫砂盆/], ["尿垫", /尿垫|尿片/], ["玩具", /玩具|逗猫棒|毛绒球/],
  ["营养品", /营养品|营养膏|化毛膏|益生菌/], ["清洁用品", /清洁用品|除臭剂|湿巾/]
];

// Store only fixed labels and flags. The process-only HMAC distinguishes
// retries from conflicting edits without retaining a searchable text digest.
const dedupKey = randomBytes(32);
export function toTrialEntry(answer) {
  const wish = answer.wish.normalize("NFKC").replace(/\s+/gu, "");
  const mentions = topics.filter(([, pattern]) => pattern.test(wish)).map(([label]) => label);
  return {
    fingerprint: createHmac("sha256", dedupKey).update(JSON.stringify(answer)).digest("hex"),
    kind: answer.kind, pets: answer.pets, goods: answer.goods, priority: answer.priority,
    wish: Boolean(wish), brand: Boolean(answer.brand), mentions
  };
}

// Only the process owner can call this; never expose the summary to the browser.
export function summarizeNeeds(answers) {
  const rows = Array.from(answers.values());
  const tally = field => {
    const counts = new Map();
    for (const row of rows) {
      for (const value of [row[field]].flat().filter(Boolean))
        counts.set(value, (counts.get(value) ?? 0) + 1);
    }
    return Object.fromEntries([...counts].sort((a, b) => b[1] - a[1]));
  };
  const unmatched = rows.filter(row => row.wish && !row.mentions.length).length;
  return { total: rows.length, sources: tally("kind"), pets: tally("pets"), goods: tally("goods"),
    mentions: tally("mentions"), unmatched,
    priority: tally("priority"), wishes: rows.filter(r => r.wish).length, brands: rows.filter(r => r.brand).length };
}

export function formatNeeds(summary) {
  const counts = values => Object.entries(values).map(([label, n]) => label + " " + n + " 份").join("、") || "暂无";
  return [
    "本次试填 " + summary.total + " 份 · 快速求购 " + (summary.sources.quick ?? 0)
      + " 份 · 需求表 " + (summary.sources.survey ?? 0) + " 份 · 小程序心愿 " + (summary.sources.mini ?? 0) + " 份",
    "商品心愿 " + summary.wishes + " 条 · 品牌建议 " + summary.brands + " 条",
    "心愿提及（同份同类只计一次）：" + counts(summary.mentions),
    "未匹配品类的心愿：" + summary.unmatched + " 条",
    "宠物：" + counts(summary.pets), "常购：" + counts(summary.goods), "偏好：" + counts(summary.priority)
  ].join("\n");
}
