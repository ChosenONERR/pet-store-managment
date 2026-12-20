import test from "node:test";
import assert from "node:assert/strict";
import {sha} from "./cloud_catalog.mjs";
import {productKey} from "./data.mjs";
import {summarize} from "./checkout_baseline.mjs";

const row = (n, extra = {}) => ({
  id:productKey(String(100000 + n)), code:"5053", shelf:5, name:"试验商品", spec:"L",
  brand:"", category:"用品", paths:["用品"], quantity:3, originalPrice:10,
  discountPrice:null, rank:1, single:true, group:null, thumb:"a".repeat(64),
  gallery:["b".repeat(64)], ...extra
});
function batch(n, ...rows) {
  const day = "2026-12-1" + n;
  const raw = JSON.stringify({version:1, date:day, rows, tree:[["用品",[]]]});
  return {raw, info:{day, at:Date.parse(day), revision:sha(raw), root:"test", edition:3}};
}
const run = (...history) => summarize(history, {...history.at(-1).info,access:"customers"});

test("相同货号不合并，改号、跨架、调价和重排不冒充换品", () => {
  const report = run(batch(1,row(1),row(2,{spec:"S"})),
    batch(2,row(2,{spec:"S"}),row(1,{code:"6010",shelf:6,discountPrice:8})));
  const [before,after] = report.batches;
  assert.equal(before.pilot.duplicateRows,2);
  assert.equal(before.pilot.candidates5,0);
  assert.equal(after.delta.matched,2);
  assert.equal(after.delta.codeChanges,1);
  assert.equal(after.delta.priceChanges,1);
  assert.equal(after.pilot.candidates5,1);
  assert.equal(after.pilot.candidates6,1);
  assert.equal(report.reviewCount,0);
  assert.ok(!JSON.stringify(report).includes(row(1).id));
});

test("同一规格键改尺码、改起购规则或消失再出现，后续批次仍需复核", () => {
  const first = batch(1,row(1),row(2,{code:"5054"}),row(3,{code:"5055"}));
  const small = row(1,{spec:"S"}), tier = row(2,{code:"5054",single:false,minimum:2});
  const report = run(first,batch(2,small,tier),batch(3,small,tier,row(3,{code:"5055"})));
  assert.equal(report.batches[1].delta.identityChanges,2);
  assert.equal(report.batches[1].delta.removed,1);
  assert.equal(report.batches[2].delta.returned,1);
  assert.equal(report.reviewCount,3);
  assert.equal(report.batches[2].pilot.candidates5,0);
});

test("同货号新键视为移除和新增，缺货不入样", () => {
  const after = run(batch(1,row(1)),batch(2,row(2,{quantity:0}))).batches[1];
  assert.equal(after.delta.removed,1);
  assert.equal(after.delta.added,1);
  assert.equal(after.delta.matched,0);
  assert.equal(after.pilot.candidates5,0);
});

test("拒绝重复键、损坏批次、倒序、跨环境与不匹配的在用回执", () => {
  const a = batch(1,row(1)), b = batch(2,row(1));
  assert.throws(() => run(a,batch(2,row(1),row(1))));
  assert.throws(() => run({...a,raw:a.raw+" "},b));
  assert.throws(() => run(b,a));
  assert.throws(() => run({...a,info:{...a.info,root:"other"}},b));
  assert.throws(() => summarize([a,b],{...a.info,access:"customers"}));
  assert.throws(() => summarize([a,b],{...b.info,access:"members"}));
});
