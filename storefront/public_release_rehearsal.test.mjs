import test from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { createHash } from "node:crypto";
import { buildPublicPage, buildReviewedPreview, projectCatalog, rehearseRelease } from "./public_release_rehearsal.mjs";

const row = (extra = {}) => ({
  id: "123456789098", code: "2099", name: "冒险与它宠物狗条", spec: "单条", brand: "冒险与它",
  category: "狗零食", shelf: 6, inStock: true, price: 0.76, priceKind: "snapshot", ...extra,
});
const snapshot = (...products) => ({ version: 1, date: "2026-12-10", products });

test("only public data enters the complete HTML, not extra snapshot keys, photos, or sample IDs", async () => {
  const input = { ...snapshot(
    row({ priceNote: "PRIVATE_PRICE_NOTE", photo: "data:image/png;base64,PRIVATE_MAIN_IMAGE", gallery: ["PRIVATE_GALLERY"],
      inventory: 987654321, aliases: "PRIVATE_ALIASES", cost: "PRIVATE_COST", skuLocation: "PRIVATE_LOCATION" }),
    row({ id: "123456789099", singleAlternativeId: "123456789098", name: "PRIVATE_HIDDEN_TIER" }),
  ), stats: { merchantId: "PRIVATE_MERCHANT", orders: ["PRIVATE_ORDER"] } };
  const { bytes, data } = await buildPublicPage(input);
  const page = bytes.toString();
  assert.doesNotMatch(page, /PRIVATE_|12345678909[89]|987654321|51180542096|52834971444/u);
  assert.match(page, /Content-Security-Policy/u);
  assert.deepEqual(Object.keys(data), ["date", "products"]);
  assert.deepEqual(data.products, [{ id: "p-000001", code: "2099", name: "冒险与它宠物狗条", spec: "单条",
    brand: "冒险与它", category: "狗零食", shelf: 2, inStock: true, price: 0.76, priceKind: "snapshot" }]);
});

test("reviewed group uses local keys and only a consistent verified tier price enters the page", async () => {
  const first = row({ groupId: "PRIVATE_GROUP", minimum: 1 });
  const tier = row({ id: "123456789099", groupId: "PRIVATE_GROUP", minimum: 10, spec: "10条起购",
    offer: { unit: "条", unitPrice: 0.6, minimumTotal: 6, kind: "regular", source: "PRIVATE_OFFER" } });
  const { data, bytes } = await buildPublicPage(snapshot(first, tier));
  assert.deepEqual(data.products.map(p => p.groupId), ["g-1", "g-1"]);
  assert.equal(data.products[1].price, null);
  assert.deepEqual(data.products[1].offer, { unit: "条", unitPrice: 0.6, minimumTotal: 6 });
  assert.equal(projectCatalog(snapshot(first, { ...tier, offer: { ...tier.offer, minimumTotal: 5 } })).products[1].offer, undefined);
  assert.doesNotMatch(bytes.toString(), /PRIVATE_GROUP|PRIVATE_OFFER/u);
});

test("null or inconsistent values never become stock quantities or unaudited prices", () => {
  const known = projectCatalog(snapshot(row({ code: null, inStock: null, priceKind: "unknown" }))).products[0];
  assert.deepEqual([known.shelf, known.inStock, known.price, known.priceKind], [null, null, null, null]);
  assert.throws(() => projectCatalog(snapshot(row({ inStock: 5 }))), /对客基础字段/u);
  assert.throws(() => projectCatalog(snapshot(row(), row())), /重复/u);
  assert.throws(() => projectCatalog({ ...snapshot(row()), date: "2026-02-30" }), /快照/u);
  assert.throws(() => projectCatalog(snapshot(row({ singleAlternativeId: "hidden" }))), /没有可演练/u);
});

test("product text cannot close the inline script and an actual platform ID in a title is blocked", async () => {
  const name = "演练</script><div>内容</div>";
  const { bytes } = await buildPublicPage(snapshot(row({ name })));
  const page = bytes.toString();
  assert.equal([...page.matchAll(/<\/script>/gu)].length, 1);
  const assignment = page.match(/^globalThis\.StorefrontSnapshot = .+;$/mu)[0];
  const context = {};
  runInNewContext(assignment, context);
  assert.equal(context.StorefrontSnapshot.products[0].name, name);
  await assert.rejects(buildPublicPage(snapshot(row({ name: "规格 123456789098" }))), /内部规格标识/u);
});

test("the forward path refuses a repeated or earlier batch before touching the output directory", async () => {
  const current = snapshot(row());
  await assert.rejects(rehearseRelease("path-not-needed", current, current), /必须晚于/u);
  await assert.rejects(rehearseRelease("path-not-needed", current, { ...current, date: "2026-12-07" }), /必须晚于/u);
});

function fakeWebP(mark) {
  const bytes = Buffer.from("RIFF\x0c\x00\x00\x00WEBPVP8 " + mark, "latin1");
  return `data:image/webp;base64,${bytes.toString("base64")}`;
}

test("local reviewed images are attached by exact variant identity, not the same shelf code", async () => {
  const sofa = row({ code: "6017", name: "沙发贴", spec: "45×100 cm" });
  const bag = row({ id: "123456789099", code: "6017", name: "灰色猫包" });
  const base = snapshot(sofa, bag);
  const bytes = Buffer.from(JSON.stringify(base));
  const saved = { ...base, photoReviewSource: createHash("sha256").update(bytes).digest("hex"),
    products: [{ ...sofa, photo: fakeWebP("sofa"), gallery: [fakeWebP("sofa"), fakeWebP("next")] }, bag] };
  const result = await buildReviewedPreview(bytes, saved);
  assert.deepEqual(result.data.products[0].gallery, saved.products[0].gallery);
  assert.equal(result.data.products[1].gallery, undefined);
  assert.doesNotMatch(result.bytes.toString(), /photoReviewSource|12345678909[89]/u);
  assert.equal((await buildPublicPage(saved)).data.products.some(p => p.gallery), false);
  const nine = Array.from({ length: 9 }, (_, index) => fakeWebP(`img${index}`));
  assert.deepEqual((await buildReviewedPreview(bytes, { ...saved, products: [
    { ...saved.products[0], gallery: nine }, bag,
  ] })).data.products[0].gallery, nine);
  await assert.rejects(buildReviewedPreview(bytes, { ...saved, products: [
    { ...saved.products[0], gallery: [...nine, fakeWebP("last"), fakeWebP("over")] }, bag,
  ] }), /未支持的图片/u);
  await assert.rejects(buildReviewedPreview(bytes, { ...saved, photoReviewSource: "other-batch" }), /基础快照不一致/u);
  await assert.rejects(buildReviewedPreview(bytes, { ...saved, products: [saved.products[1], saved.products[0]] }), /规格已变化/u);
  await assert.rejects(buildReviewedPreview(bytes, { ...saved, products: [
    { ...saved.products[0], photo: "https://example.invalid/image.webp" }, bag,
  ] }), /未支持的图片/u);
});

test("separate approval batches combine only when based on the same import and exact disjoint identities", async () => {
  const sofa = row({ code: "6017", name: "沙发贴" });
  const bag = row({ id: "123456789099", code: "6017", name: "灰色猫包" });
  const base = snapshot(sofa, bag);
  const bytes = Buffer.from(JSON.stringify(base));
  const baseReview = { ...base, photoReviewSource: createHash("sha256").update(bytes).digest("hex") };
  const first = { ...baseReview, products: [{ ...sofa, photo: fakeWebP("sofa"), gallery: [fakeWebP("sofa")] }, bag] };
  const later = { ...baseReview, products: [sofa, { ...bag, photo: fakeWebP("bag1"), gallery: [fakeWebP("bag1")] }] };
  const { data } = await buildReviewedPreview(bytes, later, first);
  assert.deepEqual(data.products.map(p => p.gallery), [[fakeWebP("sofa")], [fakeWebP("bag1")]]);
  const shared = await buildReviewedPreview(bytes, first, { ...later, products: [sofa, {
    ...bag, photo: fakeWebP("sofa"), gallery: [fakeWebP("bag1"), fakeWebP("sofa")],
  }] });
  const inline = shared.bytes.toString().match(/^globalThis\.StorefrontSnapshot = .+;$/mu)[0];
  assert.equal(inline.split(fakeWebP("sofa")).length, 2);
  const restored = {};
  runInNewContext(inline, restored);
  assert.equal(JSON.stringify(restored.StorefrontSnapshot), JSON.stringify(shared.data));
  await assert.rejects(buildReviewedPreview(bytes, first, first), /多份已挂图审批/u);
  await assert.rejects(buildReviewedPreview(bytes, first, { ...later, photoReviewSource: "earlier" }), /基础快照不一致/u);
});
