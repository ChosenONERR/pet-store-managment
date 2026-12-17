// Private event handler. Only the server SDK may supply caller identity.
const { createHash } = require("crypto");
const cloud = require("wx-server-sdk");
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const config = require("./trial.json");
let ready;

exports.main = async event => {
  try {
    const { APPID, OPENID, ENV, FROM_APPID } = cloud.getWXContext();
    if (!APPID || APPID !== config.appid || !OPENID || (ENV && ENV !== config.env) ||
        (FROM_APPID && FROM_APPID !== APPID)) return { denied:true };
    const fingerprint = createHash("sha256").update([APPID, config.env, OPENID].join(":")).digest("hex");
    if (!config.member)
      return event && event.action === "verify" ? { fingerprint } : { denied:true };
    if (config.member !== fingerprint) return { denied:true };
    if (!ready) ready = import("./shelf_reader.mjs").then(({reader}) => reader({
      appId:APPID, readers:new Set([fingerprint]), revision:config.revision,
      root:"cloud://" + config.env + "/shelf",
      read:async () => require("fs").readFileSync(__dirname + "/catalog.json"),
      sign:async () => []
    }));
    const result = await (await ready)(event, { APPID, OPENID:fingerprint });
    return { ...result, simulation:true };
  } catch { return { unavailable:true }; }
};
