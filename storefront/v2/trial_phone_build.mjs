// One isolated developer preview. Do not reuse the directory for another build.
import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";

const source = new URL("../miniprogram/", import.meta.url);
const team = process.argv[2] === "--team";
const check = process.argv.at(-1) === "--check";
assert.equal(process.argv.length, (team ? 3 : 2) + Number(check));
const out = new URL(team ? "../../outputs/xingban_team_trial_20261214/" :
  "../../outputs/xingban_phone_preview_20261214_r3/", import.meta.url);
const config = JSON.parse(await readFile(new URL("../xingban_mini_local/project.config.json", out)));
assert(/^wx[a-f0-9]{16}$/.test(config.appid) && config.projectname === "星伴宠物生活馆");
const files = ["app.js","app.json","app.wxss","source.js","sample.js","basket.js","need_guard.js","package.json",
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
replace("source.js", /\/\/ Separate, explicitly enabled[^]*?\n}\n/, "");
if (team) {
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
for (const page of ["home", "catalog"]) replace("pages/" + page + ".wxml", "本机预览", "内测");
replace("pages/cart.wxml", "本机商品", "内测商品");
content.set("project.config.json", JSON.stringify({
  projectname: config.projectname + "内测", appid: config.appid, compileType: "miniprogram",
  miniprogramRoot: "./", setting: { es6: true, urlCheck: team }
}, null, 2));
assert(!/submitWish|11697|\/api\/wishes/.test(content.get("source.js")));
if (check) {
  for (const [file, body] of content) {
    if (file.endsWith(".js")) new Function(body);
    if (file.endsWith(".json")) JSON.parse(body);
  }
  console.log("预览源码检查通过，未生成或上传", content.size);
  process.exit(0);
}
await mkdir(out);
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
