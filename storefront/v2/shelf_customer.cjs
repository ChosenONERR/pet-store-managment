const { readFile } = require("node:fs/promises");
const { caller } = require("./shelf_caller.cjs");

// Retail recreates the handler on snapshot refresh, even for an unchanged revision.
const batches = new WeakMap();
const limit = 512, maxAge = 900, margin = 120;
// Page cache (30s) overlaps preview/detail (60s); the cart can then keep a thumb for 600s.
const clientLifetime = 60 + 600;
const reuseMs = (maxAge - clientLifetime - margin) * 1000;

function valid(url) {
  if (typeof url !== "string" || !/^https:\/\/[^/\s]/.test(url) || /[\s\\]/.test(url)) return false;
  try {
    const link = new URL(url);
    return !!link.hostname && !link.username && !link.password;
  } catch { return false; }
}

async function resolveImages(cloud, batch, ids, retry = true) {
  const {links, pending} = batch;
  const now = Date.now(), missing = [], results = new Map();
  for (const id of new Set(ids)) {
    const hit = links.get(id);
    if (hit && hit.until > now) results.set(id, hit);
    else if (pending.has(id)) results.set(id, pending.get(id));
    else missing.push(id);
  }
  if (missing.length) {
    const until = now + reuseMs;
    const request = Promise.resolve().then(() =>
      cloud.getTempFileURL({fileList:missing.map(fileID=>({fileID,maxAge}))}))
      .then(({fileList}) => {
        const byId = new Map();
        for (const item of fileList) {
          if (byId.has(item.fileID)) throw Error("图片未就绪");
          byId.set(item.fileID, item);
        }
        return byId;
      });
    for (const id of missing) {
      const task = request.then(byId => {
        const item = byId.get(id);
        if (item?.status !== 0 || !valid(item.tempFileURL)) throw Error("图片未就绪");
        links.delete(id);
        if (links.size >= limit) links.delete(links.keys().next().value);
        const entry = {url:item.tempFileURL, until};
        links.set(id, entry);
        return entry;
      }).finally(() => pending.delete(id));
      pending.set(id, task);
      results.set(id, task);
    }
  }
  const entries = await Promise.all(ids.map(id=>results.get(id)));
  // A hit can age out while other images are being signed. Recheck once before handing off.
  const ready = Date.now();
  if (entries.some(entry=>entry.until <= ready)) {
    if (!retry) throw Error("图片未就绪");
    return resolveImages(cloud, batch, ids, false);
  }
  return entries.map(entry=>entry.url);
}

exports.catalogue = (cfg,cloud,reader,read) => {
  let batch = batches.get(cloud);
  if (!batch || batch.revision !== cfg.revision || batch.root !== cfg.root) {
    batch = {revision:cfg.revision, root:cfg.root, links:new Map(), pending:new Map()};
    batches.set(cloud, batch);
  }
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
      const urls = await resolveImages(cloud, batch, ids);
      return paths.map((fileID,i)=>({fileID,tempFileURL:urls[i]}));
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
