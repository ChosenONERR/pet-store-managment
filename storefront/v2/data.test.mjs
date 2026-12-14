import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createCatalog, loadCatalog, loadDesktopSample, loadShop, loadSyncCandidate, productKey } from "./data.mjs";

const seed = new URL("../../outputs/customer_storefront_preview/catalog_candidate_20261211-olnmu2iw/", import.meta.url);
// On Windows the old sandbox-private directory may be inaccessible to the desktop account.
// Both copies must match the same configured hash; compare the rebuilt images with the frozen trial.
const useOriginal = existsSync(new URL("storefront_snapshot_candidate.json", seed));
const basePath = new URL(useOriginal ? "storefront_snapshot_candidate.json" : "../shop_cart_20261212/recheck_11_base.json", seed);
const reviewPath = new URL(useOriginal ? "storefront_snapshot_review_pilot.json" : "../shop_cart_20261212/recheck_11_full_review.json", seed);
const base = (...products) => ({ version: 1, date: "2026-12-11", products });
const product = (number, fields = {}) => ({
  id: String(80000000000 + number), name: `商品${number}`, spec: "标准", brand: "", code: "2034", category: "用品",
  inStock: true, price: 8, priceKind: "snapshot", ...fields,
});
const source = (p, fields = {}) => ({ skuId: p.id, name: p.name, spec: p.spec, code: p.code,
  minimum: 1, originalPrice: 10, quantity: 3, ...fields });
const publicId = number => productKey(String(80000000000 + number));
const get = (catalog, number) => catalog.detail(publicId(number));

test("起购档须有同批完整证据；冲突或缺折扣不计价，单买替代不重复", () => {
  const build = (fields = {}, spec = "2件起购", single = false) => {
    const a = product(1, { spec, name:"猫条" }), b = product(2, { name:"猫条" });
    const items = single ? [a, b] : [a];
    return createCatalog({ snapshot:base(...items), skuParents:Object.fromEntries(items.map(p => [p.id,"a".repeat(64)])),
      sourceRows:items.map(p => source(p, p === a ?
        { minimum:2, tierDiscount:8, noPromotion:false, ...fields } : {})) });
  };
  const detail = get(build(), 1);
  assert.deepEqual([detail.minimum, detail.originalPrice, detail.discountPrice], [2,10,8]);
  assert.equal(get(build({ noPromotion:true, tierDiscount:null }),1).originalPrice, 10);
  assert.ok(get(build({ quantity:1 }),1).shortStock);
  assert.equal(build({tierDiscount:null}).unknownPrices.length, 1);
  assert.equal(build({}, "5条/盒（2条起拍）").unknownPrices.length, 1);
  assert.equal(build({}, "10件起购").unknownPrices.length, 1);
  assert.equal(build({}, "2件起购", true).list().total, 1);
});

test("verified single discount is optional and independent of original; generic discounts never qualify", () => {
  const promos = [
    [{ verifiedSingleDiscount: 7 }, [10, 7]],
    [{ verifiedSingleDiscount: 7, originalPrice: null }, [null, 7]],
    [{ verifiedSingleDiscount: 10 }, [10, null]],
    [{ verifiedSingleDiscount: 11 }, [10, null]],
    [{ verifiedSingleDiscount: 0, originalPrice: null }, [null, null]],
    [{ verifiedSingleDiscount: 1.234, originalPrice: null }, [null, null]],
    [{ verifiedSingleDiscount: "7", originalPrice: null }, [null, null]],
    [{ discountPrice: 1 }, [10, null]],
    [{ verifiedSingleDiscount: 1, minimum: null }, [null, null]],
    [{ verifiedSingleDiscount: 1, minimum: 10 }, [null, null]],
  ];
  const products = promos.map((_, i) => product(i + 1));
  const catalog = createCatalog({ snapshot: base(...products),
    sourceRows: products.map((p, i) => source(p, promos[i][0])) });
  for (const [i, [, expected]] of promos.entries()) {
    const { originalPrice, discountPrice } = get(catalog, i + 1);
    assert.deepEqual([originalPrice, discountPrice], expected, `price pair ${i + 1}`);
  }
  assert.deepEqual(catalog.unknownPrices.map(({ name }) => name), ["商品5", "商品6", "商品7", "商品9", "商品10"]);
  for (const record of catalog.unknownPrices) assert.deepEqual(Object.keys(record), ["name", "spec", "code", "reason"]);
});

test("同名同货号换规格身份时核价摘要变化，排序不影响摘要", () => {
  const make = (...ids) => {
    const products = ids.map(id => product(id, { name: "同款" }));
    return createCatalog({ snapshot: base(...products),
      sourceRows: products.map(p => source(p, { originalPrice: null })) });
  };
  assert.deepEqual(make(1).unknownPrices, make(2).unknownPrices);
  assert.notEqual(make(1).unpricedDigest, make(2).unpricedDigest);
  assert.equal(make(1, 2).unpricedDigest, make(2, 1).unpricedDigest);
});

test("source enrichment requires exact SKU and metadata; no fallback by code or name", () => {
  const products = [product(1), product(2, { spec: "B" }), product(3), product(4), product(5), product(6)];
  const [a, b, c, d, e, f] = products;
  const catalog = createCatalog({ snapshot: base(...products), sourceRows: [
    source(a, { originalPrice: 17 }), source(b, { spec: a.spec, verifiedSingleDiscount: 2 }),
    source(c, { name: a.name }), source(d, { code: "2035" }),
    source(e, { skuId: "99999999999" }), source(f, { quantity: 0, originalPrice: 19 }),
  ] });
  assert.equal(get(catalog, 1).originalPrice, 17);
  assert.equal(get(catalog, 1).quantity, 3);
  for (const n of [2, 3, 4, 5]) {
    assert.equal(get(catalog, n).originalPrice, null);
    assert.equal(get(catalog, n).discountPrice, null);
    assert.equal(get(catalog, n).quantity, null);
  }
  assert.equal(get(catalog, 6).quantity, null); // Does not overwrite the snapshot's stock flag.
  assert.equal(get(catalog, 6).originalPrice, 19);
  assert.throws(() => createCatalog({ snapshot: base(a), sourceRows: [source(a), source(a)] }), /重复/u);
  assert.throws(() => createCatalog({ snapshot: base(a), sourceRows: [source(a, { skuId: Number(a.id) })] }), /规格标识/u);
  assert.throws(() => createCatalog({ snapshot: base({ ...a, name: `商品${a.id}` }) }), /内部规格标识/u);
  const snapshotOnly = createCatalog({ snapshot: base({ ...a, priceKind: "regular" }, b) });
  assert.equal(get(snapshotOnly, 1).originalPrice, 8);
  assert.equal(get(snapshotOnly, 1).quantity, null);
  assert.equal(get(snapshotOnly, 2).originalPrice, null);
});

test("跨批新增、下架、同码换品及新起购档均按当批归属，购物车键不串用", () => {
  const a = product(1, { name: "猫粮", spec: "小袋" });
  const b = product(2, { name: "猫粮", spec: "大袋", code: "2035", inStock: false });
  const tier = product(3, { name: "猫粮", spec: "10袋起购" });
  const other = product(4, { name: a.name, spec: a.spec, code: a.code });
  const skuParents = Object.fromEntries([a, b, tier, other].map(p => [p.id, (p === other ? "b" : "a").repeat(64)]));
  const build = (...rows) => createCatalog({ snapshot: base(...rows), skuParents,
    sourceRows: rows.map(p => source(p, { quantity: p.inStock ? 3 : 0, minimum: p === tier ? 10 : 1 })) });
  const old = build(a), next = build(a, b, tier, other), last = build(b, other);
  assert.equal(old.list().total, 1);
  assert.equal(next.list({ q: "2034" }).total, 2);
  assert.deepEqual(get(next, 1).variants.map(v => v.id), [publicId(1), publicId(2)]);
  assert.equal(get(next, 2).quantity, 0);
  assert.equal(get(next, 3), null);
  assert.equal(get(next, 4).variants.length, 1);
  assert.equal(get(last, 1), null);
  assert.equal(get(last, 2).variants.length, 1);
  assert.equal(last.list({ q: "2034" }).items[0].id, publicId(4));
  assert.ok(!JSON.stringify(get(next, 1)).includes(skuParents[a.id]));
  assert.equal(build(a, { ...b, spec: " 小 袋 " }).variantSummary.ambiguous, 1);
  assert.equal(build(a, { ...b, spec: " 小 袋 " }).list().total, 2);
  assert.throws(() => build(a, { ...b, name: "另一个商品" }), /不同标题/);
  assert.throws(() => build(a, { ...b, spec: "10袋起购" }), /单买规格覆盖/);
  assert.throws(() => build(a, { ...tier, singleAlternativeId: other.id }, other), /起购档冲突/);
  delete skuParents[a.id];
  assert.throws(() => build(a, b), /归属缺失/);
});

test("reviewed groups expose true single variants; omit known tiers with alternatives, not by matching names", () => {
  const first = product(1, { groupId: "reviewed", minimum: 1, spec: "鸡肉", inStock: false });
  const second = product(2, { groupId: "reviewed", minimum: 1, spec: "牛肉" });
  const tier = product(3, { groupId: "reviewed", minimum: 10, spec: "10条起购" });
  const hidden = product(4, { singleAlternativeId: second.id });
  const standalone = product(5, { name: second.name, spec: "２０条起购" });
  const catalog = createCatalog({ snapshot: base(first, second, tier, hidden, standalone), sourceRows: [
    source(first, { quantity: 0 }), source(second), source(tier, { minimum: 10 }), source(hidden),
    source(standalone, { minimum: 1, verifiedSingleDiscount: 1 }),
  ] });
  const all = catalog.list();
  assert.equal(all.total, 2);
  assert.equal(all.items[0].id, publicId(2));
  assert.equal(all.items[0].variantCount, 2);
  assert.equal(catalog.list({ q: "鸡肉" }).items[0].id, publicId(1));
  assert.equal(catalog.list({ q: "鸡肉", inStock: true }).total, 0);
  assert.deepEqual(get(catalog, 2).variants, [{ id: publicId(1), spec: "鸡肉" }, { id: publicId(2), spec: "牛肉" }]);
  assert.equal(get(catalog, 1).quantity, 0);
  assert.equal(get(catalog, 3), null);
  assert.equal(catalog.media("thumb", publicId(3)), null);
  assert.equal(get(catalog, 4), null);
  // Its name and code coincide with a single SKU, but there is no reviewed relationship.
  const retained = get(catalog, 5);
  assert.equal(retained.spec, standalone.spec);
  assert.deepEqual([retained.originalPrice, retained.discountPrice, retained.variants], [null, null, []]);
  assert.equal(catalog.unknownPrices.length, 1);
  assert.doesNotMatch(JSON.stringify([all, get(catalog, 2), catalog.unknownPrices]), /reviewed|8000000000/u);
});

test("global search, category and stock filters, stable stock-first browsing and five-item paging", () => {
  const categories = ["用品", "猫粮", "狗粮", "猫零食", "狗零食", "猫砂", "营养", "其他"];
  const products = categories.map((category, i) => product(i + 1, { category,
    inStock: i === 0 ? false : i === 7 ? null : true, code: `${i + 1}001`,
    ...(i === 3 ? { name: "磨牙棒", brand: "PetTreat", spec: "鸡肉 50g" } : {}),
  }));
  const catalog = createCatalog({ snapshot: base(...products) });
  const first = catalog.list();
  assert.deepEqual(first.categories, ["猫粮", "狗粮", "猫零食", "狗零食", "猫砂", "营养", "用品", "其他"]);
  assert.deepEqual(first.items.map(p => p.id), [2, 3, 4, 5, 6].map(publicId));
  assert.equal(first.total, 8);
  assert.equal(first.nextOffset, 5);
  const second = catalog.list({ offset: "5" });
  assert.deepEqual(second.items.map(p => p.id), [7, 1, 8].map(publicId));
  assert.equal(second.nextOffset, null);
  assert.deepEqual(catalog.list({ offset: -2 }).items, first.items);
  assert.deepEqual(catalog.list({ offset: 100 }).items, []);
  assert.equal(catalog.list({ inStock: true }).total, 6);
  for (const q of ["猫零食", "磨牙棒", "ＰＥＴＴＲＥＡＴ", "鸡肉 50 克", "ＫＷ ４００１", "货架 4", "4 号货架", "400"]) {
    assert.deepEqual(catalog.list({ q }).items.map(p => p.id), [publicId(4)], q);
  }
  assert.equal(catalog.list({ q: "磨牙棒", category: "用品" }).total, 0);
  assert.equal(catalog.list({ q: "磨牙棒", category: "零食" }).total, 1);
  assert.equal(catalog.list({ category: "零食" }).total, 2);
  assert.equal(catalog.list({ category: "全部" }).total, 8);
});

test("cart identities survive resorting; reused codes never inherit another SKU's cart line", () => {
  const a = product(1), b = product(2);
  const id = createCatalog({snapshot: base(a, b)}).list().items[0].id;
  assert.equal(createCatalog({snapshot: base(b, a)}).detail(id).name, a.name);
  assert.equal(createCatalog({snapshot: base(b)}).detail(id), null);
});

test("real seed: verified counts, privacy, media bytes and no visible 10+/20+ KW2099 tiers", async () => {
  const catalog = await loadCatalog({basePath, reviewPath});
  assert.equal(catalog.localSample() === (await loadDesktopSample()).localSample(), true);
  assert.equal(catalog.date, "2026-12-11");
  const items = [];
  let offset = 0;
  do {
    const batch = catalog.list({ offset });
    assert.equal(batch.total, 820);
    assert.equal(batch.items.length, 5);
    items.push(...batch.items);
    offset = batch.nextOffset;
  } while (offset !== null);
  assert.equal(new Set(items.map(p => p.id)).size, 820);
  const stream = [];
  do {
    const batch = catalog.list({ mode: "browse", offset });
    stream.push(...batch.items);
    offset = batch.nextOffset;
  } while (offset !== null);
  assert.equal(stream.length, 820);
  assert.deepEqual(new Set(stream.map(p => p.id)), new Set(items.map(p => p.id)));
  assert.deepEqual(stream.filter((p,i) => p.category !== stream[i-1]?.category).map(p => p.category),
    catalog.list().categories);
  assert.equal(catalog.list({ mode: "browse", category: "狗粮" }).items[0].category, "狗粮");
  for (const q of ["KW2034","KW2084","KW2106"]) assert.equal(catalog.list({ q }).items[0].category, "猫零食");
  assert.ok(items.slice(0, 763).every(item => item.inStock === true));
  assert.ok(items.slice(763).every(item => item.inStock === false));
  assert.equal(catalog.list({ inStock: true }).total, 763);
  assert.equal(items.filter(p => p.originalPrice !== null).length, 804);
  assert.equal(items.filter(p => p.discountPrice !== null).length, 742);
  assert.equal(catalog.regularPrices.length, 62);
  assert.equal(catalog.list({ mode: "hot" }).items.length, 5);
  assert.equal(catalog.list({ q: "KW2099" }).items[0].discountPrice, 0.76);
  assert.ok(items.every(p => !("quantity" in p) && !("skuId" in p)));
  assert.equal(catalog.unknownPrices.length, 16);
  assert.equal(items.filter(p => p.thumb).length, 29);
  const details = items.map(p => catalog.detail(p.id));
  assert.ok(details.every(p => Number.isInteger(p.quantity)));
  assert.equal(details.reduce((count, p) => count + p.gallery.length, 0), 144);

  const pick = catalog.list({ q: "KW2099" });
  assert.equal(pick.total, 1);
  const item = pick.items[0];
  assert.deepEqual(Object.keys(item), ["id", "name", "spec", "code", "category", "shelf", "inStock",
    "originalPrice", "discountPrice", "thumb"]);
  assert.equal(item.originalPrice, 1);
  assert.equal(item.thumb, `/media/thumb/${item.id}`);
  const reviewed = JSON.parse(await readFile(reviewPath, "utf8"));
  const approved = reviewed.products.find(p => p.code === item.code && p.spec === item.spec);
  assert.deepEqual(catalog.media("thumb", item.id), Buffer.from(approved.photo.split(",")[1], "base64"));
  assert.deepEqual(catalog.detail(item.id).gallery, approved.gallery.map((_, i) => `/media/gallery/${item.id}/${i}`));
  for (const [index, image] of approved.gallery.entries()) {
    assert.deepEqual(catalog.media("gallery", item.id, index), Buffer.from(image.split(",")[1], "base64"));
  }
  for (const index of [-1, 0.5, "0", approved.gallery.length]) assert.equal(catalog.media("gallery", item.id, index), null);
  assert.equal(catalog.media("source", item.id), null);
  assert.equal(catalog.media("thumb", approved.id), null);
  const baseProjection = JSON.parse(await readFile(basePath, "utf8"));
  for (const tier of baseProjection.products.filter(p => p.code === "2099" && p.minimum > 1)) {
    assert.equal(catalog.detail(productKey(tier.id)), null);
    assert.equal(catalog.media("thumb", productKey(tier.id)), null);
  }
  assert.equal(catalog.list({ q: "5023" }).items[0].originalPrice, null);
});

test("shop: browse once, reach a SKU from all its departments, never attach by old shelf code", async () => {
  const shop = await loadShop({ previous: true });
  const all = filters => {
    const items = [];
    let offset = 0;
    do {
      const page = shop.list({mode: "browse", ...filters, offset});
      items.push(...page.items);
      offset = page.nextOffset;
    } while (offset !== null);
    assert.equal(new Set(items.map(p => p.id)).size, items.length);
    return items;
  };
  const items = all({});
  assert.equal(items.length, 821);
  assert.equal(items.filter(p => p.thumb).length, 24);
  assert.equal(items.filter(p => p.discountPrice).length, 753);
  assert.equal(shop.unknownPrices.length, 16);
  assert.equal(shop.regularPrices.length, 52);
  assert.equal(shop.list().categories.length, 23);
  assert.equal(shop.list({category:"猫粮",mode:"browse"}).selected, "猫咪主粮");
  assert.equal(shop.list({category:"宠物尿垫＆狗厕所",mode:"browse"}).items[0].category, "宠物尿垫＆狗厕所");
  const [a] = all({q:"KW2084"});
  for (const [category, subcategory] of [["猫咪零食","猫条肉泥"],["猫咪零食","猫咪奶制零食"],["营养保健","宠物奶粉"]]) {
    assert.ok(all({category, subcategory}).some(p => p.id === a.id));
  }
  assert.ok(all({q:"猫条肉泥"}).some(p => p.id === a.id));
  assert.equal(all({category:"品牌活动专场",subcategory:"皇家专场"}).length, 6);
  assert.equal(all({category:"狗狗主粮",subcategory:"皇家专场"}).length, 0);
  const old = await loadDesktopSample();
  const prior = old.list({q:"KW5023"}).items[0];
  assert.equal(shop.detail(prior.id).code, "5082");
  assert.equal(shop.detail(prior.id).thumb, null);
  assert.notEqual(shop.list({q:"KW5023"}).items[0].id, prior.id);
});

test("owner-approved shop: only visible reviewed items have media, including moved and shared variants", async () => {
  const shop = await loadShop();
  const items = [];
  let offset = 0;
  do {
    const page = shop.list({ mode: "browse", offset });
    items.push(...page.items);
    offset = page.nextOffset;
  } while (offset !== null);
  assert.equal(items.length, 821);
  assert.equal(items.filter(p => p.thumb).length, 785);
  assert.equal(items.filter(p => p.inStock && !p.thumb).length, 11);
  assert.ok(items.every(p => p.thumb || !p.shelf));
  const moved = shop.detail(productKey("51185971725"));
  assert.equal(moved.code, "5082");
  assert.equal(moved.gallery.length, 3);
  const accessory = items.find(p => p.code === "3060" && p.spec === "毛绒球10个");
  const kit = items.find(p => p.code === "3054" && p.spec === "毛绒球20个+发射枪");
  assert.notEqual(kit.id, accessory.id);
  assert.equal(shop.detail(accessory.id).gallery.length, 5);
  for (let n = 0; n < 5; n++) {
    assert.ok(shop.media("gallery", kit.id, n)?.length);
    assert.deepEqual(shop.media("gallery", accessory.id, n), shop.media("gallery", kit.id, n));
  }
  assert.equal(shop.unknownPrices.length, 16);
  assert.equal(shop.regularPrices.length, 52);
});

test("sync replay projects the whole shop like the dated preview without replacing it", async () => {
  function inspect(catalog) {
    const rows = [];
    let offset = 0;
    do {
      const page = catalog.list({ mode: "browse", offset });
      for (const item of page.items) {
        const detail = catalog.detail(item.id);
        assert.ok(Number.isInteger(detail.quantity));
        assert.equal(detail.quantity > 0, item.inStock);
        rows.push(detail);
      }
      offset = page.nextOffset;
    } while (offset !== null);
    return { rows, categories: catalog.list().categories, unknown: catalog.unknownPrices, regular: catalog.regularPrices };
  }
  const expected = inspect(await loadShop());
  const { catalog, reports: [report] } = await loadSyncCandidate(["--replay"]);
  assert.equal(report.new, 1);
  assert.equal(report.changed.quantity, 10);
  assert.equal(report.changed.shopDiscount, 10);
  const actual = inspect(catalog);
  assert.equal(actual.rows.length, 821);
  assert.equal(actual.rows.filter(item => item.thumb).length, 785);
  assert.deepEqual(actual, expected);
  await assert.rejects(loadSyncCandidate(["--delivery", "missing", "missing", "bad", "bad", "bad"]), /未切换版本/u);
});

test("loader fails closed on an unbound base, wrong workbook or mismatched review", async () => {
  await assert.rejects(loadCatalog({ basePath: reviewPath }), /库存导出绑定/u);
  await assert.rejects(loadCatalog({ basePath, sourcePath: basePath, reviewPath: null }), /SHA-256/u);
  await assert.rejects(loadCatalog({ basePath, reviewPath: basePath, sourcePath: null }), /审批结果与基础快照不一致/u);
});
