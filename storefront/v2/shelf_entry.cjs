const cloud = require("wx-server-sdk");
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const { SHELF_APPID, SHELF_READERS, SHELF_ROOT, SHELF_REVISION } = process.env;
const ready = import("./shelf_reader.mjs").then(({ reader }) => reader({
  appId: SHELF_APPID, readers: new Set((SHELF_READERS || "").split(",").map(v => v.trim())),
  root: SHELF_ROOT, revision: SHELF_REVISION,
  read: async fileID => (await cloud.downloadFile({ fileID })).fileContent,
  sign: async fileList => (await cloud.getTempFileURL({ fileList })).fileList
}));
exports.main = async event => {
  const context = cloud.getWXContext();
  try { return await (await ready)(event, context); }
  catch { return { unavailable: true }; }
};
