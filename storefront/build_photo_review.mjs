import { writeFile, readFile, realpath, lstat } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

// Bridge directory points to the bundled workspace node_modules.
const [, , bridge, batch] = process.argv;
if (!bridge || process.argv.length > 4) throw new Error("用法：node build_photo_review.mjs <依赖桥接目录> [独立审图批次目录]");
const runtime = createRequire(resolve(bridge, "runtime.cjs"));
const { Workbook, SpreadsheetFile } = await import(pathToFileURL(runtime.resolve("@oai/artifact-tool")));
const preview = new URL("../outputs/customer_storefront_preview/", import.meta.url);
const batchPath = batch ? await realpath(batch) : null;
if (batchPath && dirname(batchPath) !== await realpath(fileURLToPath(preview))) {
  throw new Error("隔离审图批次须位于找货预览目录下的独立子目录。");
}
const dir = batchPath ? pathToFileURL(batchPath + sep) : preview;
const outputPath = new URL(batch ? "宠速星商品图集审核.xlsx" : "宠速星商品图集审核-试跑.xlsx", dir);
if (batch && await lstat(outputPath).catch(error => { if (error.code !== "ENOENT") throw error; })) {
  throw new Error("本批已有审图工作簿，为保留您的决定，不覆盖旧文件。");
}
const { date, sheet: sheetName, headers, choices, rows } =
  JSON.parse(await readFile(new URL("photo_review_input.json", dir), "utf8"));
const workbook = Workbook.create();
const sheet = workbook.worksheets.add(sheetName);
const last = rows.length + 5;
sheet.showGridLines = false;
sheet.freezePanes.freezeRows(5);
const range = addr => sheet.getRange(addr);
range(`B2:I${last}`).format.font = { name: "Helvetica Neue", size: 10, color: "#202B33" };
range(`B2:I${last}`).format.verticalAlignment = "center";
range("A:A").format.columnWidth = 2.83203125;
for (const [col, w] of Object.entries({ B: 10, C: 31, D: 17, E: 22, F: 14, G: 32, H: 16, I: 25 })) {
  range(`${col}:${col}`).format.columnWidth = w;
}
range("B2").values = [["宠速星商品首图审核"]];
range("B2:I2").format.font = { size: 14, bold: true, color: "#202B33" };
range("B2:I2").format.rowHeight = 26;
range("B2:I2").format.borders = { bottom: { style: "thin", color: "#ADAAA2" } };
range("B3").values = [[sheetName]];
range("C3:I3").merge();
range("C3").values = [[`${rows.length} 个规格待审（商品快照 ${date}）。选「挂这张」会挂整组展示图，留空不挂图。`]];
range("B3:I3").format.rowHeight = 22;
range("B5:I5").values = [headers];
range("B5:I5").format.fill = "#EEEDEA";
range("B5:I5").format.font = { bold: true, color: "#252C34" };
range("B5:I5").format.rowHeight = 22;
range("B5:I5").format.horizontalAlignment = "center";
range(`B6:I${last}`).values = rows.map(row => [
  row.code, row.name, row.spec, row.thumbnail ? null : "暂无候选首图", null, row.reason, row.id, row.token,
]);
range(`B6:I${last}`).format.rowHeight = 112;
range(`B6:I${last}`).format.wrapText = true;
range(`B5:B${last}`).format.horizontalAlignment = "center";
range(`E5:F${last}`).format.horizontalAlignment = "center";
range(`F6:F${last}`).format.fill = "#FFF2CE";
range(`F6:F${last}`).format.font = { color: "#00549F", bold: true };
range(`F6:F${last}`).dataValidation = { rule: { type: "list", values: choices } };
rows.forEach((row, index) => {
  if (!row.thumbnail) return;
  const [width, height] = row.size;
  const scale = 127 / Math.max(width, height);
  sheet.images.add({
    dataUrl: row.thumbnail,
    anchor: { from: { row: index + 5, col: 4, rowOffsetPx: 10, colOffsetPx: 10 },
      extent: { widthPx: Math.round(width * scale), heightPx: Math.round(height * scale) } },
  });
});
workbook.recalculate();
const check = await workbook.inspect({ kind: "table", range: `${sheetName}!B5:I${last}`,
  include: "values,formulas", tableMaxRows: Math.min(rows.length + 1, 6), tableMaxCols: 8 });
if (!check.ndjson) throw new Error("审核表无法回读");
console.log("待审规格", rows.length);
const errors = await workbook.inspect({ kind: "match", searchTerm: "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
  options: { useRegex: true, maxResults: 30 } });
console.log(errors.ndjson);
const rendered = await workbook.render({ sheetName, range: `A1:I${Math.min(last, 12)}`, scale: 1, format: "png" });
await writeFile(new URL("gallery_review_check.png", dir), Buffer.from(await rendered.arrayBuffer()), batch ? { flag: "wx" } : undefined);
const output = await SpreadsheetFile.exportXlsx(workbook);
await output.save(fileURLToPath(outputPath));
