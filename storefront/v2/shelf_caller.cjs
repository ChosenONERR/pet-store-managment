// Use the per-invocation identity, never fields from the client or cached SDK alone.
const { createHash } = require("node:crypto");
exports.caller = (cfg, cloud, context) => {
  let raw = context?.environment;
  try { if (typeof raw === "string") raw = JSON.parse(raw); } catch { return null; }
  const {APPID, OPENID, ENV, FROM_APPID} = cloud.getWXContext();
  if (!APPID || APPID !== cfg.appid || typeof OPENID !== "string" || !OPENID.trim() ||
      raw?.WX_OPENID !== OPENID || raw.WX_APPID !== APPID ||
      (ENV && ENV !== cfg.env) || (FROM_APPID && FROM_APPID !== APPID)) return null;
  const user = createHash("sha256").update([APPID,cfg.env,OPENID].join(":")).digest("hex");
  if (cfg.access === "members" && Array.isArray(cfg.members) && cfg.members.includes(user)) return user;
  return cfg.access === "customers" ? user : null;
};
