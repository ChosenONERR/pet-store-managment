import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadCatalog } from "./data.mjs";

const root = fileURLToPath(new URL("../../outputs/customer_storefront_preview/", import.meta.url));
const literal = value => /^[=+@-]/u.test(value ?? "") ? `'${value}` : value ?? null;
const sheetName = "待核价格";

async function makeReport([basePath, reviewPath, sourcePath, pythonExecutable, runtimePath]) {
  if (!basePath || !reviewPath || !sourcePath || !pythonExecutable || !runtimePath) {
    throw new Error("用法：node storefront/v2/price_report.mjs <基础 JSON> <审批 JSON> <同批 XLSX> <Python> <捆绑依赖的 node_modules>");
  }
  const catalog = await loadCatalog({ basePath, reviewPath, sourcePath, pythonExecutable });
  return writePriceReport(catalog, runtimePath);
}

export async function writePriceReport({ date, unknownPrices: items }, runtimePath) {
  if (!items.length) {
    console.log("本批没有待核价格，不生成工作簿。");
    return;
  }
  const require = createRequire(resolve(runtimePath, "../price-report.cjs"));
  const { Workbook, SpreadsheetFile } = await import(pathToFileURL(require.resolve("@oai/artifact-tool")));
  const workbook = Workbook.create();
  const sheet = workbook.worksheets.add(sheetName);
  const last = 6 + items.length;
  const range = address => sheet.getRange(address);
  sheet.showGridLines = false;
  sheet.freezePanes.freezeRows(6);
  range(`A2:F${last}`).format.font = { name: "Helvetica Neue", size: 10, color: "#233B50" };
  range(`A2:F${last}`).format.verticalAlignment = "center";
  range("A:A").format.columnWidth = 2.83203125;
  for (const [col, width] of Object.entries({ B: 9, C: 52, D: 28, E: 44, F: 20 })) {
    range(`${col}:${col}`).format.columnWidth = width;
  }
  range("B2").values = [["宠速星商品待核价格"]];
  range("B2:F2").format.font = { size: 14, bold: true, color: "#233B50" };
  range("B2:F2").format.borders = { bottom: { style: "thin", color: "#A9BAC7" } };
  range("B2:F2").format.rowHeight = 22;
  range("B3").values = [[sheetName]];
  range("B5").values = [[`美团商品导出 ${date}：${items.length} 个规格没有可展示的单买价。`]];
  range("B6:F6").values = [["货号", "商品", "规格", "待核原因", "确认单买价（元）"]];
  range("B6:F6").format.fill = "#F2F2F2";
  range("B6:F6").format.font = { bold: true, color: "#233B50" };
  range("B6:F6").format.rowHeight = 14;
  range("B6:F6").format.horizontalAlignment = "center";
  const matrix = items.map(({ code, name, spec, reason }) => [literal(code), literal(name), literal(spec), literal(reason), null]);
  const body = range(`B7:F${last}`);
  body.values = matrix;
  body.format.rowHeight = 14;
  range(`C7:E${last}`).format.wrapText = true;
  for (const [index, [, name, spec, reason]] of matrix.entries()) {
    const lines = Math.max(1, Math.ceil((name?.length ?? 0) / 23), Math.ceil((spec?.length ?? 0) / 13), Math.ceil((reason?.length ?? 0) / 21));
    if (lines > 1) range(`B${7 + index}:F${7 + index}`).format.rowHeight = 14 * lines;
  }
  range(`F7:F${last}`).format.fill = "#FFF3C8";
  range(`F7:F${last}`).setNumberFormat("0.00");
  workbook.recalculate();
  if (JSON.stringify(body.values) !== JSON.stringify(matrix) || body.formulas.some(row => row.some(Boolean))) {
    throw new Error("价格清单回读不一致，未导出。");
  }

  await mkdir(root, { recursive: true });
  const parent = await realpath(root);
  if (resolve(parent) !== resolve(root)) throw new Error("价格报告目录不可重定向。");
  const directory = await mkdtemp(join(parent, "v2_owner_price-"));
  const output = join(directory, "宠速星待核价格.xlsx");
  const sample = await workbook.render({ sheetName, range: `A1:F${Math.min(last, 12)}`, format: "png" });
  await writeFile(join(directory, "check.png"), new Uint8Array(await sample.arrayBuffer()));
  const file = await SpreadsheetFile.exportXlsx(workbook);
  await file.save(output);
  console.log(`${items.length} 个规格待核，报告：${output}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) makeReport(process.argv.slice(2)).catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
