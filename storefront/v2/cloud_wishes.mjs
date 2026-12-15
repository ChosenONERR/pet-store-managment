// No public list endpoint. Only the SSH worker can obtain or acknowledge pending messages.
import { lstat, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { sha } from "./cloud_catalog.mjs";
import guard from "../miniprogram/need_guard.js";

const valid = id => typeof id === "string" && /^wish-[a-f0-9]{32}$/.test(id);
export function cleanEntry(body) {
  const text = guard.normalizeWish(body?.text);
  if (!valid(body?.id) || Object.keys(body).length !== 2 || !text ||
      /[\x00-\x08\x0b-\x1f]/.test(text)) throw Error("心愿内容无效");
  return { id: body.id, text };
}

export async function inbox(dir) {
  const stat = await lstat(dir);
  if (!stat.isDirectory() || (process.platform !== "win32" &&
      (stat.uid !== process.getuid() || stat.mode & 0o077))) throw Error("心愿目录权限异常");
  function path(id) {
    if (!valid(id)) throw Error("编号无效");
    return join(dir, id + ".json");
  }
  async function read(id) {
    try { return JSON.parse(await readFile(path(id), "utf8")); }
    catch (err) { if (err.code === "ENOENT") return null; throw err; }
  }
  async function accept(body) {
    const entry = cleanEntry(body), { id, text } = entry;
    const hash = sha(text);
    // Exclusive creation also rejects a simultaneous submission with the same id.
    try {
      await writeFile(path(id), JSON.stringify({ ...entry, hash, at:Date.now() }),
        { flag:"wx", mode:0o600, flush:true });
    } catch (err) { if (err.code !== "EEXIST") throw err; }
    const row = await read(id);
    if (row?.id !== id || row.hash !== hash) throw Error("编号冲突");
    return { id, queued:!row.done, saved:!!row.done, notified:!!row.done };
  }
  async function pending() {
    const records = [];
    for (const file of await readdir(dir)) {
      if (!/^wish-[a-f0-9]{32}\.json$/.test(file)) continue;
      const id = file.slice(0,-5);
      const row = await read(id);
      if (row?.done === true) continue;
      const entry = cleanEntry({ id, text:row?.text });
      if (row.id !== id || row.hash !== sha(entry.text) || !Number.isSafeInteger(row.at))
        throw Error("心愿校验异常");
      records.push({ ...entry, at:row.at });
    }
    return records.sort((a,b) => a.at-b.at).slice(0,20);
  }
  async function ack(id, hash) {
    const row = await read(id);
    if (row?.id !== id || row.hash !== hash) throw Error("回执不匹配");
    if (row.done) return;
    const temp = join(dir, randomUUID() + ".pending");
    await writeFile(temp, JSON.stringify({ id, hash, done:true, at:row.at }),
      { flag:"wx", mode:0o600, flush:true });
    await rename(temp, path(id));
  }
  return { accept, pending, ack };
}
