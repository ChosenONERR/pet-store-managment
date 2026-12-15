// One isolated developer preview. Do not reuse the directory for another build.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { storeSource } from "./store_source.mjs";

const source = new URL("../miniprogram/", import.meta.url);
const team = process.argv[2] === "--team";
const demoOnly = process.argv[2] === "--demo";
const store = process.argv[2] === "--store";
const check = process.argv.at(-1) === "--check";
assert(!store || check, "备案期间商城 HTTPS 构建仅允许 --check");
assert.equal(process.argv.length, (store || team || demoOnly ? 3 : 2) + Number(check));
const out = new URL(demoOnly ? "../../outputs/xingban_demo_contact_20261215/" :
  team ? "../../outputs/xingban_team_trial_20261214/" :
  "../../outputs/xingban_phone_preview_20261214_r3/", import.meta.url);
const config = JSON.parse(await readFile(new URL("../xingban_mini_local/project.config.json", out)));
assert(/^wx[a-f0-9]{16}$/.test(config.appid) && config.projectname === "星伴宠物生活馆");
const files = ["app.js","app.json","app.wxss","source.js","sample.js","basket.js","need_guard.js","package.json",
  "contact.js", "contact.wxml", "owner.js",
  ...["js","json","wxml","wxss"].map(ext => "custom-tab-bar/index." + ext),
  ...["home","catalog","cart","wish"].flatMap(page => ["pages/" + page + ".js","pages/" + page + ".wxml"])];
const content = new Map();
for (const file of files) content.set(file, await readFile(new URL(file, source), "utf8"));
const replace = (file, pattern, replacement) => {
  const before = content.get(file);
  const after = before.replace(pattern, replacement);
  assert.notEqual(before, after, file + ": template changed");
  content.set(file, after);
};
// No loopback submission code in a phone or team build.
if (!store) replace("source.js", /\/\/ Separate, explicitly enabled[^]*?\n}\n/, "");
let card;
if (store) {
  content.set("source.js", storeSource(content.get("source.js"), "https://store.example.invalid"));
  replace("app.js", "petstar:local:cart:v1", "petstar:store:cart:v1");
  for (const page of ["home","catalog"]) replace("pages/" + page + ".wxml","本机预览","更新于");
  replace("pages/cart.wxml","本机商品","到店自取");
  replace("pages/home.wxml", /<view wx:if="\{\{phone\}\}" bindtap="showDemo">[^<]+<\/view>/, "");
} else if (demoOnly) {
  // Read only the owner's explicit local input. Never embed a contact in source control.
  if (!check || process.env.PETSTAR_DEMO_CARD) {
    const { PETSTAR_DEMO_CARD: path, PETSTAR_DEMO_PHONE: phone, PETSTAR_DEMO_WECHAT: wechat } = process.env;
    assert(path && /^1\d{10}$/.test(phone || "") && /^[a-zA-Z][a-zA-Z0-9_-]{5,19}$/.test(wechat || ""), "缺少本机门店联系方式");
    card = await readFile(path);
    assert(card.length < 512 * 1024 && card.readUInt32BE(0) === 0x89504e47 &&
      card.readUInt32BE(16) === 958 && card.readUInt32BE(20) === 1415, "请使用已确认的微信原始名片");
    content.set("owner.js", "module.exports = " + JSON.stringify({ phone, wechat, card: "/owner.png" }) + ";\n");
  }
  const definitions = content.get("source.js").split(/\r?\n/).filter(line =>
    /^(const (sample|idPattern|demo) =|module\.exports =)/.test(line));
  assert.equal(definitions.length, 4);
  definitions.splice(3, 0, "function selectSource() { return demo; }",
    "function thumbnails() {}", "async function photo() { return null; }");
  content.set("source.js", definitions.join("\n") + "\n");
  replace("app.js", "petstar:trial:cart:v1", "petstar:demo-map:cart:v1");
  replace("pages/wish.wxml", "不用留姓名和联系方式。留言会保存在店铺内部表格，并私信通知店主。",
    "这是模拟预览，填写的内容不会发给店主。");
  for (const [file, body] of content) {
    assert(!/wx\.(request|downloadFile|login)\(|https?:\/\/(?!www\.w3\.org\/)|1169[67]|18481/.test(body), file);
  }
} else if (team) {
  content.set("team.js", await readFile(new URL("./trial_team_client.js", import.meta.url), "utf8"));
  replace("source.js", 'const origin = "http://127.0.0.1:11696";', 'const team = require("./team");\nconst origin = team.origin;');
  replace("source.js", "wx.request(", "team.request(");
  replace("source.js", "wx.downloadFile(", "team.downloadFile(");
  replace("source.js", "if (!/^\\d{4}-", 'if (result.source !== "team-trial" || !/^\\d{4}-');
  replace("source.js", /function selectSource\(query\) \{[^]*?\n\}/, `function selectSource() {
  return team.enabled() ? { ...local, phone: true, team: true } : demo;
}`);
  replace("app.js", "petstar:local:cart:v1", "petstar:team:cart:v1");
} else {
  replace("source.js", "http://127.0.0.1:11696", "http://159.75.159.236:18481");
  replace("source.js", /timeout: 8000,/g, 'timeout: 8000, header: { "X-Storefront-Trial": "mini" },');
  assert.equal(content.get("source.js").split("X-Storefront-Trial").length, 3);
  replace("source.js", "if (!/^\\d{4}-", 'if (result.source !== "cloud-trial" || result.batch !== "2026-12-14" || !/^\\d{4}-');
  replace("source.js", /function selectSource\(query\) \{[^]*?\n\}/, `function selectSource() {
  if (wx.getAccountInfoSync().miniProgram.envVersion !== "develop") return demo;
  return { ...local, phone: true };
}`);
  replace("app.js", "petstar:local:cart:v1", "petstar:phone:20261214:cart:v1");
}
if (!store) {
  for (const page of ["home", "catalog"]) replace("pages/" + page + ".wxml", "本机预览", "内测");
  replace("pages/cart.wxml", "本机商品", "内测商品");
}
content.set("project.config.json", JSON.stringify({
  projectname: config.projectname + "内测", appid: config.appid, compileType: "miniprogram",
  miniprogramRoot: "./", setting: { es6: true, urlCheck: store || team || demoOnly }
}, null, 2));
if (!store) assert(!/submitWish|11697|\/api\/wishes/.test(content.get("source.js")));
if (check) {
  for (const [file, body] of content) {
    if (file.endsWith(".js")) new Function(body);
    if (file.endsWith(".json")) JSON.parse(body);
  }
  console.log("预览源码检查通过，未生成或上传", content.size);
  process.exit(0);
}
await mkdir(out);
if (card) await writeFile(new URL("owner.png", out), card, { flag: "wx" });
await mkdir(new URL("pages/", out));
await mkdir(new URL("custom-tab-bar/", out));
await mkdir(new URL("banners/", out));
for (const name of ["food","snack","care"]) {
  const file = "banners/" + name + ".jpg";
  const bytes = await readFile(new URL(file, source));
  assert(bytes.length < 256 * 1024 && bytes.readUInt16BE() === 0xffd8);
  await writeFile(new URL(file, out), bytes, { flag: "wx" });
  assert(bytes.equals(await readFile(new URL(file, out))));
}
for (const [file, body] of content) {
  const path = new URL(file, out);
  await writeFile(path, body, { flag: "wx" });
  assert.equal(await readFile(path, "utf8"), body);
}
console.log("独立开发预览副本已核对", content.size);
