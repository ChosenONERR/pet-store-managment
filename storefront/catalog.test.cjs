const test = require("node:test");
const assert = require("node:assert/strict");
const { products, searchProducts } = require("./catalog.js");

test("10 real variants with unique IDs, bulk tier not counted in the public list", () => {
  assert.equal(new Set(products.map(p => p.id)).size, 10);
  assert.equal(searchProducts().length, 9);
  assert.equal(searchProducts("", "全部", true).length, 8);
});
test("category and brand: dry food plus complete staple wet food, and a cross-pet search", () => {
  assert.deepEqual(searchProducts("猫粮").map(p => p.name), ["艾尔全价牛肉鲑鱼猫粮", "鲜朗主食猫罐"]);
  assert.deepEqual(searchProducts("鲜朗").map(p => p.category), ["狗粮", "猫粮"]);
  assert.deepEqual(searchProducts("零食").map(p => p.category), ["猫零食", "狗零食"]);
});
test("warehouse codes, full-width keyboard and optional KW", () => {
  for (const q of ["5023", "kw5023", "ＫＷ５０２３", "kw 5023"]) {
    const [pad, ...other] = searchProducts(q);
    assert.equal(pad.code, "5023");
    assert.equal(pad.price, null);
    assert.equal(other.length, 0);
  }
});
test("same-code bulk price stays hidden and original price is labelled", () => {
  assert.deepEqual(searchProducts("2099").map(p => p.price), [0.76]);
  assert.equal(searchProducts("2034")[0].priceKind, "regular");
  assert.equal(searchProducts("2034")[0].price, 1);
});
test("spec and shelf query normalization, filters compose", () => {
  for (const q of ["鲜朗 2kg", "鲜朗 2 公斤", "鲜朗 2千克", "鲜朗 1 号货架"]) {
    assert.deepEqual(searchProducts(q).map(p => p.code), ["1010"]);
  }
  assert.deepEqual(searchProducts("零食", "猫粮"), []);
  assert.deepEqual(searchProducts("果核"), []);
  assert.deepEqual(searchProducts("4157 4号货架").map(p => p.code), ["4157"]);
});
