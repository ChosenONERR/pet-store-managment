// File store. Trial paths and the private, timestamped store use separate receipts.
import { link, lstat, readFile, readdir, realpath, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { checkImage, checkManifest, cloudCatalog, digest, sha } from "./cloud_catalog.mjs";

export async function openTrial(root) {
  if (!/^petstar-v2-trial-[a-zA-Z0-9]{6}$/.test(basename(root)) ||
      !(await lstat(root)).isDirectory() || dirname(await realpath(root)) !== await realpath(tmpdir()))
    throw Error("仅支持独立演练目录");
  return openStore(root, false);
}

export async function openPrivateStore(root) {
  if (basename(root) !== "data" || basename(dirname(root)) !== "petstar-store-v1")
    throw Error("非独立商城目录");
  for (const path of [dirname(root), root]) {
    const stat = await lstat(path);
    if (!stat.isDirectory() || (process.platform !== "win32" &&
        (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw Error("商城目录权限异常");
  }
  return openStore(root, true);
}

function openStore(root, timed) {
  async function read(name, limit) {
    const file = join(root, name);
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size > limit) throw Error("接收文件异常");
    return readFile(file);
  }
  async function put(name, data) {
    const file = join(root, randomUUID() + ".pending");
    await writeFile(file, data, { flag: "wx", mode: 0o600, flush: true });
    await rename(file, join(root, name));
  }
  const image = key => read(key + ".webp", 1048576);
  async function load(key) {
    if (!digest(key)) throw Error("版本摘要无效");
    const bytes = await read(key + ".json", 8388608);
    if (sha(bytes) !== key) throw Error("清单摘要不符");
    const doc = JSON.parse(bytes);
    for (const [hash, limit] of checkManifest(doc)) checkImage(await image(hash), hash, limit);
    return cloudCatalog(doc, image);
  }
  async function history() {
    const files = (await readdir(root)).filter(f => /^v-\d{10}$/.test(f)).sort().reverse();
    const seq = files.length ? Number(files[0].slice(2)) : 0;
    return { files, seq };
  }
  async function marker(name) {
    const raw = (await read(name, timed ? 180 : 64)).toString();
    const value = timed ? JSON.parse(raw) : { key: raw };
    if (!digest(value.key) || (timed && !Number.isSafeInteger(value.at))) throw Error("版本记录损坏");
    return value;
  }
  async function version(name) {
    const { key, at } = await marker(name);
    return { key, at, catalog: await load(key) };
  }
  async function current(files = null) {
    files ??= (await history()).files;
    for (const file of files) {
      try { return { ...await version(file), fallback: file !== files[0] }; }
      catch { /* A broken revision must not take down its predecessor. */ }
    }
    throw Error("没有可用版本");
  }
  async function activate(key, seq, at) {
    const catalog = await load(key);
    const next = "v-" + String(seq + 1).padStart(10, "0");
    // Same-volume exclusive link: competing writers cannot overwrite a newer decision.
    const pending = join(root, randomUUID() + ".receipt");
    await writeFile(pending, timed ? JSON.stringify({ key, at }) : key, { flag: "wx", mode: 0o600, flush: true });
    await link(pending, join(root, next));
    return catalog.date;
  }
  async function rollback(expected) {
    if (timed) throw Error("私有商城禁止无时间戳回滚");
    const { files, seq } = await history();
    if (!files.length || (await read(files[0], 64)).toString() !== expected)
      throw Error("回退前版本已变化");
    for (const file of files.slice(1)) {
      let previous;
      try { previous = await version(file); } catch { continue; }
      if (previous.key !== expected) return activate(previous.key, seq);
    }
    throw Error("没有可回退的版本");
  }
  async function receive(doc, key, fetchImage, at) {
    const bytes = Buffer.from(JSON.stringify(doc));
    if (sha(bytes) !== key) throw Error("传输清单摘要错误");
    const required = checkManifest(doc);
    const { files, seq } = await history();
    const priorMarker = files.length ? await marker(files[0]) : null;
    const last = priorMarker?.key;
    if (timed) {
      if (!Number.isSafeInteger(at) || at > Date.now() + 300000 ||
          new Date(at + 28800000).toISOString().slice(0,10) !== doc.date ||
          (last && (at < priorMarker.at || (at === priorMarker.at && key !== last))))
        throw Error("批次时间无效或版本冲突");
    } else if (last && last !== key) {
      if (!digest(last)) throw Error("版本记录损坏");
      const prior = await read(last + ".json", 8388608);
      if (sha(prior) !== last || JSON.parse(prior).date >= doc.date) throw Error("旧批次或同日冲突");
    }
    let sent = 0, transferred = 0;
    for (const [hash, limit] of required) {
      try { checkImage(await image(hash), hash, limit); continue; }
      catch (err) { if (err.code && err.code !== "ENOENT") throw err; }
      const data = await fetchImage(hash);
      checkImage(data, hash, limit);
      await put(hash + ".webp", data);
      sent++;
      transferred += data.length;
    }
    await put(key + ".json", bytes);
    const changed = key !== last || (timed && at !== priorMarker?.at);
    if (changed) await activate(key, seq, at);
    else {
      await load(key);
      if ((await history()).seq !== seq) throw Error("重试期间版本已变化");
    }
    return { key, date: doc.date, sent, transferred, reused: required.size - sent, changed, ...(timed ? { at } : {}) };
  }
  // Read the next small commit marker, not the entire image directory, on each
  // request. Only one request verifies the new revision while others await it.
  function follow() {
    let active, refreshing;
    async function latest() {
      if (refreshing) return refreshing;
      refreshing = (async () => {
        if (active) {
          try { await lstat(join(root, "v-" + String(active.seq + 1).padStart(10, "0"))); }
          catch (e) { if (e.code === "ENOENT") return active; throw e; }
        }
        const { files, seq } = await history();
        const next = await current(files);
        if (!next.fallback) active = { seq, ...next };
        return next;
      })();
      try { return await refreshing; } finally { refreshing = undefined; }
    }
    return {
      snapshot: latest,
      async list(query) { return (await latest()).catalog.list(query); },
      async detail(id) { return (await latest()).catalog.detail(id); },
      async media(...args) { return (await latest()).catalog.media(...args); }
    };
  }
  return { current: () => current(), rollback, receive, follow };
}
