import assert from "node:assert/strict";
import test from "node:test";
import { overlay, loadVariantPreview } from "./variant_preview.mjs";

function fixture() {
  const products = ["small", "large", "ten"].map((spec, i) => ({ id: String(i), name: "样品", spec }));
  return { snapshot: { products }, sourceRows: products.map(p =>
    ({ skuId: p.id, minimum: p.id === "2" ? 10 : 1 })) };
}

test("归组只修改预览，不替换原版本或起购档", () => {
  const original = fixture();
  const [a, b, c] = overlay(original, [["0", "1"]]).snapshot.products;
  assert.ok(a.groupId && a.groupId === b.groupId);
  assert.equal(c.groupId, undefined);
  assert.deepEqual(original, fixture());
});

test("拒绝缺失、重复、原有绑定、不同商品和多件起购", () => {
  for (const groups of [[], [["0"]], [["0", "1"], ["1", "0"]], [["0", "2"]], [["0", "9"]]])
    assert.throws(() => overlay(fixture(), groups));
  for (const patch of [{ name: "另一个" }, { spec: " SMALL " }, { groupId: "old" }, { singleAlternativeId: "0" }]) {
    const payload = fixture();
    Object.assign(payload.snapshot.products[1], patch);
    assert.throws(() => overlay(payload, [["0", "1"]]));
  }
});

test("不从任意路径或未绑定的名称读入商品组", async () => {
  await assert.rejects(loadVariantPreview("../variant_check_" + "a".repeat(64) + ".json"), /文件名/);
});
