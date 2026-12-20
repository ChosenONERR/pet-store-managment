// P0 offline evidence only. No identifiers, product text or private paths in the report.
import {readFile, readdir} from "node:fs/promises";
import {pathToFileURL} from "node:url";
import {cloudCatalog, sha} from "./cloud_catalog.mjs";

const outputs = new URL("../../outputs/", import.meta.url);
const pilot = row => row.shelf === 5 || row.shelf === 6;
const price = row => row.discountPrice ?? row.originalPrice;
const identity = ["name", "spec", "brand", "single", "minimum", "stripsPerBox"];
export const sameSpec = (a,b) => identity.every(key=>a[key]===b[key]);

export function summarize(history, active) {
  if (history.length < 2 || active.access !== "customers") throw Error("缺少顾客版或可对比的历史批次");
  const latest = history.at(-1).info;
  if (latest.at !== active.at || latest.revision !== active.revision)
    throw Error("最新批次与本机顾客版回执不一致");
  const seen = new Set(), flagged = new Set(), batches = [];
  let previous = new Map(), last = 0;
  for (const {info, raw} of history) {
    const doc = JSON.parse(raw);
    if (info.edition !== 3 || !info.root || info.root !== latest.root ||
        !Number.isSafeInteger(info.at) || info.at <= last || info.day !== doc.date ||
        new Date(info.at + 28800000).toISOString().slice(0,10) !== info.day ||
        sha(raw) !== info.revision) throw Error("批次时间、版本、来源或清单不一致");
    const catalog = cloudCatalog(doc);
    const rows = new Map(doc.rows.map(row => [row.id, row]));
    const delta = {matched:0, added:0, removed:0, returned:0, identityChanges:0, codeChanges:0, priceChanges:0};
    const codes = new Map();
    for (const row of doc.rows) {
      const detail = catalog.detail(row.id);
      if (!detail || ["id","name","spec","code","quantity","originalPrice","discountPrice","minimum","stripsPerBox"]
        .some(key => detail[key] !== row[key])) throw Error("按规格打开详情不一致");
      if (row.code) codes.set(row.code, (codes.get(row.code) || 0) + 1);
      const old = previous.get(row.id);
      if (old) {
        delta.matched++;
        if (old.code !== row.code) delta.codeChanges++;
        if (price(old) !== price(row)) delta.priceChanges++;
        if (!sameSpec(old,row)) {
          delta.identityChanges++;
          flagged.add(row.id);
        }
      } else if (seen.has(row.id)) {
        delta.returned++;
        flagged.add(row.id);
      } else if (last) delta.added++;
      seen.add(row.id);
    }
    for (const id of previous.keys()) if (!rows.has(id)) delta.removed++;
    const shelf = doc.rows.filter(pilot);
    const stock = row => row.quantity >= (row.minimum ?? 1);
    const eligible = shelf.filter(row => stock(row) && !flagged.has(row.id) && row.single &&
      row.code && codes.get(row.code) === 1 && row.code[0] === String(row.shelf));
    batches.push({day:doc.date, details:rows.size, delta:last ? delta : null,
      duplicateCodes:[...codes.values()].filter(n => n > 1).length,
      missingCodes:doc.rows.filter(row => !row.code).length,
      pilot:{total:shelf.length, kw5053:codes.get("5053") ?? 0,
        duplicateRows:shelf.filter(row => codes.get(row.code) > 1).length,
        stocked:shelf.filter(stock).length,
        candidates5:eligible.filter(row => row.shelf === 5).length,
        candidates6:eligible.filter(row => row.shelf === 6).length}});
    previous = rows;
    last = info.at;
  }
  return {batches, reviewCount:flagged.size};
}

export async function checkedHistory() {
  const root = new URL("xingban_shelf_private/batches/", outputs);
  const history = [];
  for (const entry of await readdir(root, {withFileTypes:true})) {
    if (!entry.isDirectory() || !/^\d{13}-[a-f0-9]{32}$/.test(entry.name)) continue;
    const dir = new URL(entry.name + "/", root);
    if (!(await readdir(dir)).includes("receipt.json")) continue;
    const info = JSON.parse(await readFile(new URL("receipt.json", dir), "utf8"));
    if (info.edition !== 3) continue;
    if (entry.name !== info.at + "-" + info.folder) throw Error("回执目录不匹配");
    history.push({info, raw:await readFile(new URL("catalog.json", dir), "utf8")});
  }
  const active = JSON.parse(await readFile(new URL("xingban_shelf_candidate/active.json", outputs), "utf8"));
  history.sort((a,b) => a.info.at - b.info.at);
  const report = summarize(history, active);
  return {history,report};
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  checkedHistory().then(({report}) => console.log(JSON.stringify(report, null, 2))).catch(() => {
    console.error("本机历史核对未完成，请检查版本 3 清单、回执与在用批次，不据此生成价签。");
    process.exitCode = 1;
  });
}
