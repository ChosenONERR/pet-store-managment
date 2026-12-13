import { readFile, mkdir, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";

const url = name => new URL(name, import.meta.url);
const args = process.argv.slice(2);
if (args.length > 1 || (args.length === 1 && !["--full", "--photo-pilot", "--variant-pilot", "--review-pilot"].includes(args[0]))) {
  throw new Error("用法：node storefront/preview.mjs [--full | --photo-pilot | --variant-pilot | --review-pilot]");
}
const photoPilot = args[0] === "--photo-pilot";
const reviewPilot = args[0] === "--review-pilot";
const variantPilot = args[0] === "--variant-pilot" || reviewPilot;
const full = args.length > 0;
const dir = url("../outputs/customer_storefront_preview/");
const source = full ? await readFile(new URL(variantPilot ? "storefront_snapshot_variant_pilot.json" : "storefront_snapshot.json", dir)) : null;
const snapshot = photoPilot || reviewPilot ? JSON.parse(await readFile(new URL(
  photoPilot ? "storefront_snapshot_photo_pilot.json" : "storefront_snapshot_review_pilot.json", dir), "utf8"))
  : full ? JSON.parse(source.toString("utf8")) : null;
if ((photoPilot || reviewPilot) && snapshot?.photoPilotSource !== createHash("sha256").update(source).digest("hex")) {
  throw new Error("商品快照已更新，请重新从本地清单生成图片试跑。");
}
if (full && (snapshot?.version !== 1 || !/^\d{4}-\d{2}-\d{2}$/u.test(snapshot.date)
    || !Array.isArray(snapshot.products) || !snapshot.products.length)) {
  throw new Error("商品快照无效，请先导入本地美团库存导出。");
}
// Excel text is data, even if it contains HTML or a script closing tag.
const data = full ? `globalThis.StorefrontSnapshot = ${JSON.stringify({
  date: snapshot.date, products: snapshot.products,
}).replace(/</gu, () => "\\u003c")};\n` : "";
const files = ["index.html", "tokens.css", "storefront.css", "catalog.js", "app.js"];
const [html, tokens, css, catalog, app] = await Promise.all(files.map(name => readFile(url(name), "utf8")));
const bundle = html
  .replace('<link rel="stylesheet" href="tokens.css">', () => `<style>\n${tokens}\n${css}\n</style>`)
  .replace(/\s*<link rel="stylesheet" href="storefront\.css">/u, "")
  .replace(/\s*<script defer src="(?:catalog|app)\.js"><\/script>/gu, "")
  .replace("</body>", () => `<script>\n${data}${catalog}\n${app}\n</script>\n</body>`);
await mkdir(dir, { recursive: true });
const filename = reviewPilot ? "宠速星全店找货预览-审图结果.html" : variantPilot ? "宠速星全店找货预览-多规格试跑.html"
  : photoPilot ? "宠速星全店找货预览-图片试跑.html" : full ? "宠速星全店找货预览.html" : "宠速星找货预览.html";
await writeFile(new URL(filename, dir), bundle, "utf8");

if (args[0] === "--full") {
  const visible = snapshot.products.filter(p => !p.singleAlternativeId);
  const regular = visible.filter(p => p.priceKind === "regular");
  const pending = visible.filter(p => p.price === null);
  const cell = value => String(value ?? "—").replace(/[<>&|`\\]/gu, c => `&#${c.codePointAt(0)};`);
  const table = (rows, headings, values) => {
    const columns = ["货号", "商品", "规格", "规格 ID", ...headings];
    return [
      `| ${columns.join(" | ")} |`,
      `| ${columns.map(() => "---").join(" | ")} |`,
      ...rows.map(p => `| ${[p.code, p.name, p.spec, p.id, ...values(p)].map(cell).join(" | ")} |`),
    ].join("\n");
  };
  const report = [
    "# 全店找货价格核对",
    `美团库存导出：${snapshot.date} 批次。仅供店主核对，不随顾客页面发布。`,
    `## 导出无营销价 · ${regular.length} 个规格`,
    "预览直接展示导出原价。导出的「无」指该批次没有生效的折扣价。",
    table(regular, ["原价"], p => [`¥${p.price.toFixed(2)}`]),
    `## 单买价无法核实 · ${pending.length} 个规格`,
    "预览不显示金额。优先核对买一个、买一片或买一包时的售价；若确实不能单买，保留现状，不采用批量价。",
    table(pending, ["待核对原因", "单买价（店主填写）"], p => [p.priceNote, ""]),
  ].join("\n\n");
  await writeFile(new URL("全店找货价格核对.md", dir), `${report}\n`, "utf8");
}
