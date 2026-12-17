import assert from "node:assert/strict";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const read = (file, encoding = "utf8") => readFile(new URL(file, import.meta.url), encoding);
const mini = file => read("../miniprogram/" + file);
const json = value => JSON.stringify(value, null, 2);

// No runtime switch from a QR query parameter. Keep all five approved tabs, including the read-only wish form.
export async function build({ appid, env } = {}) {
  const cloud = appid !== undefined || env !== undefined;
  if (cloud) {
    assert(/^wx[a-f0-9]{16}$/.test(appid) && typeof env === "string" && /^[a-z][a-z0-9-]{3,63}$/.test(env),
      "请先确认本店应用和云开发环境");
  }
  const files = new Map();
  const app = JSON.parse(await mini("app.json"));
  files.set("mini/brand.png", await read("../miniprogram/brand.png", null));
  files.set("mini/app.json", await mini("app.json"));
  for (const file of ["app.js", "app.wxss", "basket.js", "need_guard.js", "contact.js", "contact.wxml",
    ...["js","json","wxml","wxss"].map(ext => "custom-tab-bar/index." + ext),
    ...app.pages.flatMap(page => [page + ".js", page + ".wxml"])]) {
    files.set("mini/" + file, await mini(file));
  }
  files.set("mini/owner.js", "module.exports = {};\n");
  const change = (path, pattern, value) => {
    const before = files.get("mini/" + path);
    const after = before.replace(pattern, value);
    assert(after !== before, "模板有变：" + path);
    files.set("mini/" + path, after);
  };
  change("app.js", 'this.key = this.source.local ? "petstar:local:cart:v1" : "petstar:trial:cart:v1";',
    'this.key = source.cartKey;');
  change("pages/wish.wxml", "不用留姓名和联系方式。留言会保存在店铺内部表格，并私信通知店主。",
    "这是模拟预览，填写的内容不会发给店主。");
  change("pages/wish.js", "!!app.source.submitWish", "false");
  // The catalog watcher compares its frozen read-only preview byte for byte.
  if (cloud) change("pages/wish.js", "例如：能进些无香、好铲的豆腐猫砂吗？我想要XX品牌的猫粮/狗粮", "例如：\\n想买 XX 品牌的猫粮，店里能进货吗？\\n最近有折扣活动吗？能送货上门吗？\\n能进些颗粒状的豆腐猫砂吗？木薯砂或膨润土猫砂也行，希望结团紧实、好铲。");
  change("pages/wish.js", /    const \{ source \} = getApp\(\);[^]*?(?=\n  \}\s*\}\);)/,
    '    this.setData({ hint: "当前为只读预览，留言还没有发出。" });');
  change("pages/home.wxml", /  <view class="preview-status" wx:if=[^]*?(?=  <view class="connection")/,
    cloud ? '  <view class="preview-status" wx:if="{{day}}">库存参考 · 更新于 {{day}}</view>\n'
      : '  <view class="preview-status">模拟货架 · 非店内实价</view>\n');
  change("pages/home.wxml", /^.*bindtap="(?:debug|showDemo)".*$/gm, "");
  change("pages/home.js", /  debug\(\) \{[^]*?(?=  campaign\()/, "");
  change("pages/home.js", /function connectionError[^]*?(?=Page\(\{)/, "");
  change("pages/home.js", /error: source\.store \?[^]*?enableDebug \}/, 'error: "商品暂时无法更新，请稍后重试。" }');
  change("pages/home.js", /, demo, selectSource/, "");
  change("pages/home.js", /, phone, canReconnect: [^\n]*,/, ",");
  change("pages/catalog.wxml", "本机预览", "库存参考 · 更新于");
  change("pages/cart.wxml", "本机商品", "内测商品");
  for (const key of ["food","snack","care"]) {
    const file = "banners/" + key + ".jpg";
    files.set("mini/" + file, await read("../miniprogram/" + file, null));
  }
  if (cloud) {
    files.set("mini/source.js", await read("shelf_source.js"));
    change("source.js", 'const environment = "";', "const environment = " + json(env) + ";");
    change("basket.js", 'const { find } = require("./sample");', "const find = () => null;");
    for (const file of ["shelf_reader.mjs","cloud_catalog.mjs","shop_index.mjs"])
      files.set("functions/shelf/" + file, await read(file));
    files.set("functions/shelf/index.js", await read("shelf_entry.cjs"));
    files.set("functions/shelf/package.json", json({ name: "shelf", private: true, main: "index.js",
      dependencies: { "wx-server-sdk": "3.0.1" } }));
  } else {
    files.set("mini/sample.js", await mini("sample.js"));
    files.set("mini/source.js", [
      'const sample = require("./sample");',
      'const demo = { local:false, list:sample.list, detail:sample.find, cartKey:"petstar:shelf:demo:v1" };',
      'module.exports = { selectSource:()=>demo, idPattern:/^p-\\d{39}$/, demo };'
    ].join("\n"));
  }
  files.set("project.config.json", json({ appid: appid || "touristappid",
    projectname: cloud ? "星伴货架内测" : "星伴货架模拟", compileType:"miniprogram",
    miniprogramRoot:"mini/", ...(cloud ? { cloudfunctionRoot:"functions/" } : {}),
    setting:{ es6:true, urlCheck:true } }));
  for (const [path, content] of files) {
    if (Buffer.isBuffer(content)) continue;
    if (path.endsWith(".js")) new Function(content);
    if (path.endsWith(".json")) JSON.parse(content);
    if (path.startsWith("mini/"))
      assert(!/127\.0\.0\.1|wx\.request\(|submitWish|wx\.setEnableDebug|SHELF_READERS/.test(content), path);
  }
  return files;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [mode = "--check", ...args] = process.argv.slice(2);
  assert(["--check","--preview","--cloud"].includes(mode) && args.length === 0);
  const cloud = mode === "--cloud";
  const files = await build(cloud ? { appid: process.env.SHELF_APPID || "", env: process.env.SHELF_ENV || "" } : {});
  if (mode !== "--check") {
    const base = new URL("../../outputs/", import.meta.url);
    const root = new URL(cloud ? "xingban_shelf_cloud/" : "xingban_shelf_preview/", base);
    await mkdir(base, { recursive:true });
    await mkdir(root);
    for (const [file, content] of files) {
      const url = new URL(file, root);
      await mkdir(new URL(".", url), { recursive:true });
      await writeFile(url, content, { flag:"wx" });
      assert((await readFile(url)).equals(Buffer.from(content)));
    }
  }
  console.log(mode, "已核对文件数", files.size, "未上传");
}
