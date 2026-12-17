// Opt-in integration build only. Never called by --watch or ordinary preview.
import { readFile } from "node:fs/promises";
import { bundle } from "./shelf_private.mjs";

const page = ext => readFile(new URL("../miniprogram/pages/wish." + ext, import.meta.url), "utf8");

export async function wishCandidate(cfg, origin) {
  if (typeof origin !== "string" ||
      !/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(origin) ||
      new URL(origin).origin !== origin)
    throw Error("需在构建时指定已确认的 HTTPS 心愿域名");
  const { mini } = await bundle(cfg);
  mini.set("mini/pages/wish.js", await page("js"));
  mini.set("mini/pages/wish.wxml", await page("wxml"));
  mini.set("mini/source.js", mini.get("mini/source.js") + `
shelf.submitWish = function ({ id, text }) {
  return new Promise((resolve, reject) => wx.request({
    url: ${JSON.stringify(origin + "/api/wishes")}, method:"POST", timeout:10000,
    data:{ id, text }, header:{ "content-type":"application/json", "X-Petstar-Wish":"mini" },
    success({statusCode, data}) {
      const queued = statusCode === 202;
      if ((queued || statusCode === 200) && data?.id === id &&
          data.queued === queued && data.saved === !queued && data.notified === !queued)
        resolve(data);
      else reject(Error("心愿回执不匹配"));
    },
    fail: reject
  }));
};
`);
  return mini;
}
