import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import sample from "../miniprogram/sample.js";
import basket from "../miniprogram/basket.js";
import source from "../miniprogram/source.js";
import { lineStatus, nextCount } from "./cart.js";

test("双端购物车：起购量、余量不足与旧数量失效，金额按分试算", () => {
  const row = { id:"x", minimum:10, quantity:12, inStock:true, originalPrice:1, discountPrice:0.8 };
  const sum = n => basket.cart({ x:n }, () => row);
  assert.equal(nextCount(row, 0), 10);
  assert.equal(nextCount(row, 10), 11);
  assert.equal(sum(10).total, "8.00");
  assert.equal(sum(11).total, "8.80");
  assert.equal(lineStatus(row, 10), "");
  assert.ok(lineStatus(row, 9));
  assert.equal(sum(9).total, "0.00");
  assert.equal(sum(9).lines[0].below, true);
  row.quantity = 9;
  assert.ok(lineStatus(row, 10));
  assert.equal(sum(10).total, "0.00");
  assert.ok(basket.show(row).note);
});

const require = createRequire(import.meta.url);
test("五条装只按条计价，五条 9.85 元，库存或数量不够不计入", () => {
  const row = { id:"x", minimum:5, stripsPerBox:5, originalPrice:null, discountPrice:1.97,
    inStock:true, quantity:6 };
  assert.equal(nextCount(row, 0), 5);
  const sum = x => basket.cart({ x }, () => row);
  assert.equal(sum(5).total, "9.85");
  assert.equal(sum(6).total, "11.82");
  assert.match(sum(4).lines[0].note, /5 条起购/);
  row.quantity = 0;
  row.inStock = false;
  assert.equal(basket.show(row).price, "1.97");
  assert.equal(basket.show(row).note, "暂时缺货");
  assert.equal(sum(5).total, "0.00");
  assert.equal(lineStatus(row, 5), "缺货");
});

test("本机图：限制来源、同图去重、失败可重试、翻页后不串图", async () => {
  const jobs = [];
  globalThis.wx = { downloadFile: options => jobs.push(options) };
  try {
    const id = "p-" + "8".repeat(39);
    const thumb = "http://127.0.0.1:11696/media/thumb/" + id;
    const page = { data: { items: [{ id }] }, setData(patch) { this.patch = patch; } };
    assert.equal(await source.photo("https://example.invalid/media/thumb/" + id), "");
    assert.equal(await source.photo("http://127.0.0.1:11696/api/catalog"), "");
    source.thumbnails(page, "items", [{ id, thumb }]);
    const same = source.photo(thumb);
    assert.equal(jobs.length, 1);
    page.data.items[0].id = "different";
    jobs[0].success({ statusCode: 200, tempFilePath: "wxfile://tmp/a" });
    assert.equal(await same, "wxfile://tmp/a");
    assert.equal(page.patch, undefined);
    const gallery = thumb.replace("/thumb/", "/gallery/") + "/0";
    const miss = source.photo(gallery);
    jobs[1].success({ statusCode: 403 });
    assert.equal(await miss, "");
    const retry = source.photo(gallery);
    jobs[2].success({ statusCode: 200, tempFilePath: "wxfile://tmp/b" });
    assert.equal(await retry, "wxfile://tmp/b");
  } finally { delete globalThis.wx; }
});

test("模拟货号搜索、五条翻页和购物车按分计价，未知价格和缺货不计", () => {
  assert.equal(sample.list({ q: "kw9001" }).total, 1);
  const first = sample.list(), second = sample.list({ offset: first.nextOffset });
  assert.equal(first.nextOffset, 5);
  assert.equal(second.nextOffset, null);
  const ids = first.items.concat(second.items).map(row => row.id);
  assert.equal(new Set(ids).size, first.total);
  const result = basket.cart({ [ids[0]]: 2, [ids[1]]: 1, [ids[5]]: 1, [ids[6]]: 1, unknown: 7 });
  assert.equal(result.count, 3);
  assert.equal(result.total, "88.80");
  assert.equal(basket.cart({ [ids[0]]: 8 }).count, 0);
});

test("模拟原生四页：跳转、加减、重读、缺货与心愿单", async () => {
  let app, page, stored, route;
  const cache = new Map();
  globalThis.App = options => { app = options; };
  globalThis.Page = options => { page = { ...options, setData(patch) {
    for (const [key, value] of Object.entries(patch)) {
      const match = key.match(/^(items|hot)\[(\d+)\]$/);
      if (match) this.data[match[1]][match[2]] = value;
      else if (key === "detail.images") this.data.detail.images = value;
      else this.data[key] = value;
    }
  } }; };
  globalThis.getApp = () => app;
  globalThis.wx = {
    getStorageSync: key => structuredClone(key.endsWith(":display") ? cache.get(key) : stored),
    setStorageSync: (key, rows) => { if (key.endsWith(":display")) cache.set(key, structuredClone(rows)); else stored = structuredClone(rows); },
    switchTab: ({ url }) => { route = url; },
    showToast() {}, pageScrollTo() {}
  };
  const click = dataset => ({ currentTarget: { dataset } });
  try {
    const config = require("../miniprogram/app.json");
    require("../miniprogram/app.js");
    app.onLaunch();
    const pages = config.pages.map(name => {
      const layout = readFileSync(new URL("../miniprogram/" + name + ".wxml", import.meta.url), "utf8");
      require("../miniprogram/" + name + ".js");
      for (const [, method] of layout.matchAll(/(?:bind|catch)\w+="(\w+)"/g)) assert.equal(typeof page[method], "function");
      return page;
    });
    const [home, catalog, cart, wish] = pages;
    assert.equal(config.window.navigationBarTitleText, "宠速星宠物用品店");
    assert.equal(home.data.banners.length, 3);
    for (const [index, banner] of home.data.banners.entries()) {
      const bytes = readFileSync(new URL("../miniprogram/banners/" + banner.key + ".jpg", import.meta.url));
      assert.equal(bytes.readUInt16BE(0), 0xffd8);
      for (const tapIndex of [0,1]) {
        wx.showActionSheet = ({ success }) => success({ tapIndex });
        home.campaign(click({ index }));
        assert.equal(app.route.category, banner.options[tapIndex]);
        assert(sample.list(app.route).items.length);
      }
    }
    home.search({ detail: { value: "猫粮" } });
    assert.equal(route, "/pages/catalog");
    await home.onLoad();
    assert.equal(home.data.hot.length, 8);
    assert.equal(new Set(home.data.hot.map(p => p.id)).size, 8);
    await catalog.onShow();
    assert.equal(catalog.data.items.length, 2);
    const id = catalog.data.items[0].id;
    await catalog.open(click({ id }));
    assert.equal(catalog.data.detail.id, id);
    assert.equal(catalog.data.items[0].variantCount, 2);
    assert.deepEqual(catalog.data.detail.variants.map(v => v.spec), ["500g", "1.5kg"]);
    await catalog.open(click({ id: catalog.data.detail.variants[1].id }));
    assert.equal(catalog.data.detail.quantity, 3);
    assert.equal(catalog.data.detail.price, "49.00");
    await catalog.add(click({ id }));
    app.lines = {};
    app.onLaunch();
    await cart.onShow();
    assert.equal(cart.data.total, "19.90");
    assert.match(basket.shoppingList(cart.data), /货号 9001/);
    assert.equal(cart.data.savings, "4.10");
    const demoSource = app.source;
    app.onLaunch();
    app.source = { ...demoSource, detail: async () => { throw Error("offline"); } };
    await cart.onShow();
    assert.equal(cart.data.lines[0].name, sample.find(id).name);
    assert.equal(cart.data.lines[0].code, "9001");
    assert.equal(cart.data.units, 1);
    assert.equal(cart.data.estimate, "19.90");
    assert.equal(basket.shoppingList(cart.data), "");
    app.source = { ...demoSource, detail: async () => ({ ...sample.find(id), discountPrice:18 }) };
    await app.refreshCart();
    assert.equal(cart.data.lines[0].changed, true);
    assert.equal(cart.data.total, "18.00");
    app.source = demoSource;
    await cart.change(click({ id, by: -1 }));
    assert.equal(cart.data.count, 0);
    const original = app.source;
    app.source = { detail: async () => ({ ...sample.find(id), minimum:10, quantity:11, originalPrice:0.8, discountPrice:null }) };
    await app.change(id, 1);
    assert.equal(app.lines[id], 10);
    await app.change(id, 1);
    assert.equal(app.lines[id], 11);
    await cart.onShow();
    assert.equal(cart.data.total, "8.80");
    await cart.change(click({id, by:-1}));
    assert.equal(cart.data.total, "8.00");
    await cart.change(click({id, by:-1}));
    assert.equal(cart.data.count, 0);
    app.source = original;
    await catalog.search({ detail: { value: "测试心愿" } });
    catalog.wish();
    wish.onShow();
    await wish.save();
    assert.match(wish.data.hint, /只读/);
    const sent = [];
    app.source = { ...original, submitWish: async row => {
      sent.push(row);
      return { id: row.id, saved: true, notified: sent.length > 1 };
    } };
    for (const value of ["    \n", "微信：sample_id"]) {
      wish.edit({ detail: { value } });
      await wish.save();
    }
    assert.equal(sent.length, 0);
    wish.edit({ detail: { value: "店铺会搞活动吗？" } });
    await Promise.all([wish.save(), wish.save()]);
    assert.equal(sent.length, 1);
    assert.match(wish.data.hint, /已记录/);
    await wish.save();
    assert.equal(sent[0].id, sent[1].id);
    assert.equal(wish.data.wish, "");
    app.source = original;
    assert.deepEqual(stored, {});
    await catalog.search({ detail: { value: "" } });
    assert.equal(catalog.data.items.length, 5);
    await Promise.all([catalog.onReachBottom(), catalog.onReachBottom()]);
    assert.equal(catalog.data.items.length, 10);
    assert.equal(new Set(catalog.data.items.map(row => row.id)).size, 10);
    assert.equal(catalog.data.next, null);
    wx.getDeviceInfo = () => ({ platform: "android" });
    assert.equal(source.selectSource({ local: "1" }).local, false);
    wx.getDeviceInfo = () => ({ platform: "devtools" });
    assert.equal(source.selectSource({}).local, false);
    const trialKey = app.key;
    stored = undefined;
    app.onLaunch({ query: { local: "1" } });
    assert.notEqual(app.key, trialKey);
    const replies = [];
    wx.request = options => replies.push(options);
    const slow = catalog.search({ detail: { value: "旧商品" } });
    const fast = catalog.search({ detail: { value: "新商品" } });
    const second = sample.list().items[1];
    const success = data => ({ statusCode: 200, data });
    const result = row => success({ batch: "2026-12-12", items: [row], nextOffset: null, categories: [] });
    replies[1].success(result(second));
    replies[0].success(result(sample.find(id)));
    await Promise.all([slow, fast]);
    assert.equal(catalog.data.items[0].id, second.id);
    const pending = catalog.open(click({ id }));
    catalog.close();
    replies[2].success(success({ ...sample.find(id), variants: [], gallery: [] }));
    await pending;
    assert.equal(catalog.data.detail, null);
    const invalid = app.source.detail(id);
    replies[3].success(success({ ...sample.find(id), variants: [], gallery: ["https://example.invalid/pic"] }));
    await assert.rejects(invalid, /图集路径/);
    app.lines = { [id]: 2 };
    const failed = cart.onShow();
    replies[4].fail(new Error("offline"));
    await failed;
    assert.equal(cart.data.total, "0.00");
    assert.equal(cart.data.pending, 1);
    assert.equal(cart.data.estimate, "");
    assert.equal(cart.data.units, 2);
    assert.equal(basket.shoppingList(cart.data), "");
    assert.equal(app.lines[id], 2);
    cart.onHide();
    const variants = [sample.find(id), second].map(({ id, spec }) => ({ id, spec }));
    const openFirst = catalog.open(click({ id }));
    replies[5].success(success({ ...sample.find(id), variants, gallery: ["/media/gallery/" + id + "/0"] }));
    await openFirst;
    assert.equal(catalog.data.detail.variants.length, 2);
    const switchSpec = catalog.open(click({ id: second.id }));
    replies[6].success(success({ ...second, variants, gallery: ["/media/gallery/" + second.id + "/0"] }));
    await switchSpec;
    assert.equal(catalog.data.detail.price, "49.00");
    assert.ok(catalog.data.detail.gallery[0].endsWith(second.id + "/0"));
    const addSecond = catalog.add(click({ id: second.id }));
    replies[7].success(success({ ...second, variants, gallery: [] }));
    await addSecond;
    assert.deepEqual(stored, { [id]: 2, [second.id]: 1 });
    const reload = cart.onShow();
    replies[8].success(success({ ...sample.find(id), discountPrice: 10.01, variants, gallery: [] }));
    replies[9].success({ statusCode: 404 });
    await reload;
    assert.equal(cart.data.total, "20.02");
    assert.equal(cart.data.lines[1].note, "已下架");
    cart.onHide();
    const downloads = [];
    wx.downloadFile = handlers => downloads.push(handlers);
    const openGallery = catalog.open(click({ id }));
    replies[10].success(success({ ...sample.find(id), variants,
      gallery: [0, 1, 2].map(i => "/media/gallery/" + id + "/" + i) }));
    await openGallery;
    const finish = async i => {
      downloads[i].success({ statusCode: 200, tempFilePath: "wxfile://tmp/" + i });
      await new Promise(resolve => setImmediate(resolve));
    };
    await finish(1);
    assert.deepEqual(catalog.data.detail.images, []);
    await finish(0);
    assert.deepEqual(catalog.data.detail.images, []);
    await finish(2);
    assert.deepEqual(catalog.data.detail.images, [0, 1, 2].map(i => "wxfile://tmp/" + i));
    const late = catalog.open(click({ id: second.id }));
    replies[11].success(success({ ...second, variants, gallery: ["/media/gallery/" + second.id + "/0"] }));
    await late;
    catalog.close();
    await finish(3);
    assert.equal(catalog.data.detail, null);
    const real = app.source;
    let debugEnabled = false;
    wx.setEnableDebug = options => { debugEnabled = true; return options.success(); };
    app.source = { ...real, phone: true, list: async () => {
      if (!debugEnabled) throw { errMsg: "request:fail url not in domain list" };
      return { categories: [], items: [], batch: "2026-12-14" };
    } };
    await home.onLoad();
    assert.match(home.data.error, /调试/);
    assert(home.data.canDebug && !debugEnabled);
    home.debug();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(home.data.error, "");
    assert.equal(home.data.day, "2026-12-14");
    app.source.list = async () => { throw { errMsg: "request:fail timeout" }; };
    await home.onLoad();
    assert.match(home.data.error, /超时/);
    wx.reLaunch = () => {};
    stored = undefined;
    home.showDemo();
    assert.equal(app.source.local, false);
    assert.deepEqual(app.lines, {});
    assert.equal(app.key, trialKey);
  } finally {
    for (const name of ["App", "Page", "getApp", "wx"]) delete globalThis[name];
  }
});
