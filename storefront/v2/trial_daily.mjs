// Local only: the schedule never runs this one-shot private trial.
import { readFile } from "node:fs/promises";
import { sha } from "./cloud_catalog.mjs";

const day = "2026-12-14";
const key = sha("petstar:storefront:daily:v1:" + day);
const expected = "a12abbfc2061e982bc6c1e3f97586bd6e20dee6a62f6c299bbab5e032e461dd3";

export function validateDaily(pointer, receipt, result, data) {
  if (pointer.key !== key || pointer.day !== day || pointer.digest !== expected)
    throw Error("定时批次或候选内容已变化");
  for (const record of [receipt, result]) {
    if (record.day !== day || record.status !== "checked" || record.digest !== expected ||
        record.coverageVerified !== true ||
        ["missing","unpriced","ambiguous","galleryIssues","membershipIssues"].some(k => record[k] !== 0))
      throw Error("定时批次未通过");
  }
  if (sha(data) !== expected) throw Error("定时批次内容指纹不符");
  const payload = JSON.parse(data);
  if (payload.snapshot.date !== day || payload.chain) throw Error("非指定批次");
  return payload;
}

export async function dailyPayload() {
  const root = new URL("../../outputs/customer_storefront_preview/", import.meta.url);
  const dir = new URL("owner_sync_" + key + "/", root);
  const pointer = new URL("owner_checked.json", root);
  const json = async url => JSON.parse(await readFile(url));
  const before = await json(pointer);
  const receipt = await json(new URL("../../agent/state/storefront_daily_" + day + ".json", import.meta.url));
  const result = await json(new URL("result.json", dir));
  const data = await readFile(new URL("candidate.json", dir));
  if (JSON.stringify(before) !== JSON.stringify(await json(pointer))) throw Error("核验期间通过版本已变化");
  return validateDaily(before, receipt, result, data);
}
