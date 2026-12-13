import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

// One-shot acceptance check. Start the separate loopback preview before running.
const [address, runtime, chromiumPath, output] = process.argv.slice(2);
const url = URL.parse(address);
if (url?.hostname !== "127.0.0.1" || url.protocol !== "http:" || !runtime || !chromiumPath || !output) {
  throw new Error("用法：node storefront/v2/check_browser.mjs <本机 URL> <捆绑 node_modules> <Chromium> <截图目录>");
}
const require = createRequire(resolve(runtime, "../acceptance.cjs"));
const { chromium } = require("playwright");
const browser = await chromium.launch({ executablePath: chromiumPath, headless: true });
const errors = [];
const requests = [];
await mkdir(output, { recursive: true });
try {
  const responseSizes = await Promise.all(["/catalog?", "/api/catalog"].map(async route => {
    const response = await fetch(`${url.origin}${route}`);
    assert.equal(response.status, 200);
    return (await response.arrayBuffer()).byteLength;
  }));
  const page = await browser.newPage({ viewport: { width: 375, height: 860 }, isMobile: true, hasTouch: true });
  page.setDefaultTimeout(7000);
  const overflow = () => page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  page.on("pageerror", error => errors.push(error.message));
  page.on("request", request => requests.push(new URL(request.url()).pathname));
  for (const width of [320, 375, 414, 768]) {
    await page.setViewportSize({ width, height: 860 });
    assert.equal((await page.goto(url.origin)).status(), 200);
    await page.locator('main a[href="/catalog"]').first().waitFor({ state: "visible" });
    assert.equal(await overflow(), false, `home at ${width}`);
    await page.locator("#picks img").first().waitFor();
    await page.waitForLoadState("networkidle");
    if (width === 375) await page.screenshot({ path: join(output, "home.png"), fullPage: true });

    requests.length = 0;
    const body = await page.goto(`${url.origin}/catalog?`);
    assert.equal(body.status(), 200);
    assert.ok((await body.body()).length < 30_000, "catalog HTML stays small");
    await page.locator("#items li").first().waitFor({ state: "visible" });
    assert.ok(await page.locator("#items .product-row").count() >= 5);
    assert.equal(await overflow(), false, `catalog at ${width}`);
    assert.ok(!requests.some(path => path.startsWith("/media/gallery/")));
    await page.waitForLoadState("networkidle");
    if (width === 375) await page.screenshot({ path: join(output, "catalog.png") });
  }
  await page.setViewportSize({ width: 375, height: 860 });
  const trigger = (action, params) => Promise.all([
    page.waitForResponse(response => {
      const requested = new URL(response.url());
      return requested.pathname === "/api/catalog"
        && Object.entries(params).every(([key, value]) => requested.searchParams.get(key) === value)
        && response.ok();
    }),
    action(),
  ]);
  const shop = !!await page.locator('[data-category="猫咪主粮"]').count();
  const cat = shop ? "猫咪主粮" : "猫粮";
  const dog = shop ? "狗狗主粮" : "狗粮";
  if (shop) {
    // Old preview processes serve the same categories and initial sample photos.
    for (const [code, count] of [["1051", 5], ["1053", 5], ["1067", 8]]) {
      await page.goto(url.origin + "/catalog?q=" + code);
      const row = page.locator(".product-row").filter({ hasText: code }).first();
      await row.waitFor();
      assert.equal(await row.locator("img").count(), 1, "缺已审首图，检查是否旧预览：" + code);
      await row.locator("img").evaluate(image => image.decode());
      const item = (await (await fetch(url.origin + "/api/catalog?q=" + code)).json()).items.find(p => p.code === code);
      const detail = await (await fetch(url.origin + "/api/product/" + item.id)).json();
      assert.equal(detail.gallery.length, count);
    }
    await page.goto(url.origin + "/catalog");
  }
  await page.locator(`.category-button[data-category="${cat}"]`).click();
  await page.waitForFunction(name => document.querySelector(".section-title h3")?.textContent === name, cat);
  await page.evaluate(() => window.scrollTo(0,document.body.scrollHeight));
  await page.waitForFunction(() => document.querySelectorAll("#items .product-row").length >= 10);
  assert.equal(await page.locator("#more, #in-stock").count(), 0);
  for (let i = 0; i < 24; i++) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    await page.waitForFunction(() => document.querySelector("#items").getAttribute("aria-busy") === "false");
    if (await page.locator(`[data-category="${dog}"][aria-pressed="true"]`).count()) break;
    await page.waitForTimeout(80);
  }
  await page.locator(`[data-category="${dog}"][aria-pressed="true"]`).waitFor();
  if (shop) {
    await page.locator('[data-category="品牌活动专场"]').click();
    await page.getByRole("button", { name: "皇家专场", exact: true }).click();
    await page.locator('.sub-option[aria-pressed="true"]').filter({ hasText: "皇家专场" }).waitFor();
    assert.deepEqual(await page.locator(".sub-option").evaluateAll(nodes => nodes.slice(0, 2).map(n => n.textContent)), ["全部", "皇家专场"]);
    await page.locator(".product-row").first().waitFor();
    await page.waitForLoadState("networkidle");
    await page.screenshot({ path: join(output, "brand.png") });
    assert.equal(await overflow(), false);
    await page.goto(url.origin + "/catalog?category=猫粮");
    await page.locator('.sub-option').filter({ hasText: "正装猫粮" }).first().waitFor();
    await page.waitForLoadState("networkidle");
    await page.screenshot({ path: join(output, "food.png") });
  }
  await page.locator("#query").fill("KW2099");
  const single = page.locator(".product-row").filter({ hasText: "2099" });
  await single.waitFor();
  assert.match(await single.locator(".price-sale").innerText(), /0\.76/);
  assert.match(await single.locator("del").innerText(), /1\.00/);
  await page.locator("#items .add").first().click();
  const sum = page.locator("#basket-total");
  const totalIs = text => page.waitForFunction(value => document.getElementById("basket-total").innerText.includes(value), text);
  await totalIs("0.76");
  await page.reload();
  await totalIs("0.76");
  await single.click();
  await page.locator("#detail-actions button").click();
  await totalIs("1.52");
  const stored = JSON.parse(await page.evaluate(() => localStorage.getItem("petstar:huanchang:cart:v1")));
  assert.equal(stored.length, 1);
  assert.match(stored[0][0], /^p-\d{39}$/);
  assert.deepEqual(stored[0].slice(1), [2]);
  await page.goto(url.origin);
  await totalIs("1.52");
  await page.locator("#basket").click();
  await page.locator('button[aria-label="增加一件"]').click();
  await totalIs("2.28");
  await page.locator('button[aria-label="减少一件"]').click();
  await totalIs("1.52");
  await page.keyboard.press("Escape");
  await page.locator("#picks .add").first().click();
  await page.waitForFunction(() => document.getElementById("basket-count").textContent.includes("3 件"));
  await page.locator("#basket").click();
  assert.equal(await page.locator(".cart-line").count(), 2);
  await page.waitForTimeout(2400);
  await page.screenshot({ path: join(output, "cart.png") });
  const other = await browser.newPage();
  await other.goto(url.origin, { waitUntil: "networkidle" });
  assert.ok(await other.locator("#basket").isHidden(), "other browser profile has no access to this cart");
  await other.addInitScript(() => {
    Object.defineProperty(window, "localStorage", { get() { throw new Error("blocked"); } });
  });
  await other.reload();
  await other.locator("#picks .add").first().click();
  await other.locator("#basket").click();
  assert.match(await other.locator("#memory").innerText(), /仅本页有效/);
  await other.reload();
  assert.ok(await other.locator("#basket").isHidden());
  await other.close();
  await page.locator(".remove").last().click();
  await totalIs("1.52");
  await page.keyboard.press("Escape");
  const changed = candidate => candidate.pathname.startsWith("/api/product/");
  await page.route(changed, async route => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...await response.json(), discountPrice: 0.65 } });
  });
  await page.reload();
  await totalIs("1.30");
  await page.unroute(changed);
  await page.route(changed, async route => {
    const response = await route.fetch();
    await route.fulfill({ json: { ...await response.json(), quantity: 1 } });
  });
  await page.locator("#basket").click();
  await page.locator(".cart-price").filter({ hasText: "库存不足" }).waitFor();
  assert.match(await sum.innerText(), /0\.00/);
  await page.locator('button[aria-label="减少一件"]').click();
  await totalIs("0.76");
  await page.keyboard.press("Escape");
  await page.unroute(changed);
  await page.route(changed, route => route.fulfill({ status: 404 }));
  await page.reload();
  await page.locator("#basket").click();
  await page.getByText("已下架", { exact: true }).waitFor();
  assert.match(await sum.innerText(), /0\.00/);
  await page.unroute(changed);
  page.once("dialog", dialog => dialog.accept());
  await page.locator("#clear-cart").click();
  await page.reload();
  assert.ok(await page.locator("#basket").isHidden());
  requests.length = 0;
  await page.goto(url.origin + "/catalog");
  await trigger(() => page.locator("#query").fill("鲜朗"), { q: "鲜朗" });
  await page.waitForFunction(() => document.querySelector("#items")?.textContent.includes("鲜朗"));
  await trigger(() => page.locator("#query").fill("1010"), { q: "1010" });
  const product = page.locator("#items button").filter({ hasText: "1010" }).first();
  await product.waitFor({ state: "visible" });
  assert.ok(!requests.some(path => path.startsWith("/media/gallery/")));
  await product.click();
  await page.locator("#detail[open]").waitFor({ state: "visible" });
  await page.waitForFunction(() => /1010/u.test(document.querySelector("#detail-code")?.textContent ?? ""));
  await page.locator("#gallery img").first().waitFor({ state: "visible" });
  await page.waitForFunction(() => document.querySelector("#gallery img")?.naturalWidth > 0);
  assert.match(await page.locator("#detail-quantity").innerText(), /剩\s*\d+\s*件|缺货/u);
  await page.screenshot({ path: join(output, "detail.png") });
  await page.locator("#photo-next").click();
  await page.waitForFunction(() => document.querySelector("#gallery img")?.src.endsWith("/1"));
  await page.keyboard.press("Escape");
  await page.locator("#detail[open]").waitFor({ state: "hidden" });
  let releaseStale;
  let announceStale;
  const staleStarted = new Promise(resolveStarted => { announceStale = resolveStarted; });
  const staleGate = new Promise(resolveRelease => { releaseStale = resolveRelease; });
  const staleUrl = candidate => candidate.pathname === "/api/catalog" && candidate.searchParams.get("q") === "猫粮";
  await page.route(staleUrl, async request => {
    announceStale();
    await staleGate;
    // A superseded request may have been aborted before the late response arrives.
    await request.continue().catch(() => {});
  });
  await page.locator("#query").fill("猫粮");
  await staleStarted;
  await trigger(() => page.locator("#query").fill("1010"), { q: "1010" });
  await product.waitFor({ state: "visible" });
  releaseStale();
  await page.unroute(staleUrl);
  assert.equal(await page.locator("#query").inputValue(), "1010");
  assert.match(await page.locator("#items").innerText(), /1010/u);
  await page.goto(`${url.origin}/catalog?q=${encodeURIComponent("找不到的商品123456")}`);
  await page.locator("#reset-filters").waitFor({ state: "visible" });
  await page.locator("#ask").click();
  assert.equal(await page.locator("#quick textarea").inputValue(), "找不到的商品123456");
  await page.locator("#quick button").click();
  await page.locator("#quick").getByText(/试填成功/).waitFor();
  assert.equal((await page.goto(url.origin + "/survey")).status(), 200);
  await page.screenshot({ path: join(output, "survey.png"), fullPage: true });
  await page.locator("input[value='猫']").check();
  await page.locator("#survey button").click();
  await page.locator("#survey").getByText(/试填成功/).waitFor();
  assert.deepEqual(errors, []);
  console.log("浏览器通过：4 种宽度、空查询入口、分类、自动加载、购物车跨页保留/隔离/重新计价/下架、品牌和货号搜索、无结果、详情库存、延迟图集、问卷入口。");
  console.log(`页面 HTML ${responseSizes[0]} 字节，首批 5 条 JSON ${responseSizes[1]} 字节（不含 CSS、JS 和可见缩略图）。`);
} finally {
  await browser.close();
}
