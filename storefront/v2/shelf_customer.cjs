const { readFile } = require("node:fs/promises");
const { caller } = require("./shelf_caller.cjs");

exports.catalogue = (cfg,cloud,reader,read) => {
  // Only this closure can pass the internal reader role after checking each request.
  const role = Symbol("verified shopper");
  const run = reader({
    appId:cfg.appid, readers:new Set([role]), root:"cloud://"+cfg.env+"/shelf",
    revision:cfg.revision, updatedAt:cfg.updatedAt, levels:true, read,
    sign: async paths => {
      const ids = paths.map(path => {
        const key = /\/([a-f0-9]{64})\.webp$/.exec(path)?.[1];
        const folder = cfg.images[key];
        if (!key || !/^[a-f0-9]{32}$/.test(folder)) throw Error("商品图片未核实");
        return cfg.root+"/"+folder+"/"+key+".webp";
      });
      const {fileList} = await cloud.getTempFileURL({fileList:ids.map(fileID=>({fileID,maxAge:900}))});
      const links = new Map(fileList.map(item=>[item.fileID,item]));
      return paths.map((fileID,i)=>{
        const result = links.get(ids[i]);
        if (result?.status !== 0 || !result.tempFileURL?.startsWith("https://")) throw Error("图片未就绪");
        return {fileID,tempFileURL:result.tempFileURL};
      });
    }
  });
  return async (event,context) => {
    if (!caller(cfg,cloud,context) || !["list","detail","quote"].includes(event?.action))
      return {denied:true};
    return run(event,{APPID:cfg.appid,OPENID:role});
  };
};

let active;
exports.main = async (event,context) => {
  try {
    if (!active) {
      const cloud = require("wx-server-sdk");
      cloud.init({env:cloud.DYNAMIC_CURRENT_ENV});
      const {reader} = await import("./shelf_reader.mjs");
      active = exports.catalogue(require("./customer.json"),cloud,reader,()=>readFile(__dirname+"/catalog.json"));
    }
    return await active(event,context);
  } catch { return {unavailable:true}; }
};
