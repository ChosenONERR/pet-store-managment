// Only the WeChat runtime can supply the identity. No probe, writes or HTTP entry.
const { createHash } = require("node:crypto");
const { readFile } = require("node:fs/promises");
const cloud = require("wx-server-sdk");
const config = require("./private.json");
cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
let ready;
function requestIdentity(context) {
  // No process.env fallback: SDK context alone may outlive the current invocation.
  const raw = context?.environment;
  if (!raw) return null;
  try { return typeof raw === "string" ? JSON.parse(raw) : raw; }
  catch { return null; }
}
exports.main = async (event, context) => {
  try {
    const identity = requestIdentity(context);
    if (!identity?.WX_OPENID || identity.WX_APPID !== config.appid) return { denied:true };
    const { APPID, OPENID, ENV, FROM_APPID } = cloud.getWXContext();
    if (APPID !== identity.WX_APPID || OPENID !== identity.WX_OPENID || (ENV && ENV !== config.env) ||
        (FROM_APPID && FROM_APPID !== APPID)) return { denied:true };
    const fingerprint = createHash("sha256").update([APPID,config.env,OPENID].join(":")).digest("hex");
    if (config.member !== fingerprint) return { denied:true };
    if (!ready) ready = import("./shelf_reader.mjs").then(({ reader }) => reader({
      updatedAt:config.updatedAt, levels:config.edition === 3, appId:APPID, readers:new Set([fingerprint]), revision:config.revision,
      root:"cloud://" + config.env + "/shelf",
      read:() => readFile(__dirname + "/catalog.json"),
      sign:async paths => {
        const files = paths.map(path => {
          const key = /\/([a-f0-9]{64})\.webp$/.exec(path)?.[1];
          const folder = config.images[key];
          if (!key || !/^[a-f0-9]{32}$/.test(folder)) throw Error("图集未核实");
          return config.root + "/" + folder + "/" + key + ".webp";
        });
        const {fileList} = await cloud.getTempFileURL({
          fileList:files.map(fileID => ({fileID,maxAge:900}))
        });
        const byId = new Map(fileList.map(row => [row.fileID,row]));
        return paths.map((fileID,i) => {
          const item = byId.get(files[i]);
          if (item?.status !== 0 || !item.tempFileURL?.startsWith("https://")) throw Error("图片未就绪");
          return { fileID, tempFileURL:item.tempFileURL };
        });
      }
    }));
    return await (await ready)(event,{APPID,OPENID:fingerprint});
  } catch { return {unavailable:true}; }
};
