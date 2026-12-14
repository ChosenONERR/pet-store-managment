// One-shot, non-promotable private audit. No active-version pointer.
import { lstat, readFile, writeFile } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { auditCatalog, checkAuditManifest, checkImage, sha } from "./cloud_catalog.mjs";
import { startStorefrontV2 } from "./preview.mjs";

export const pinned = "765000ad371a4de3df46e73370bef7339386acd0dcadd3422aacfceba551c3d5";
export const dailyPin = "e7749f65db0f25f3b0129037d99659d962927f999e27e04d30c5066c52f381ad";
const ensure = ok => { if (!ok) throw Error("验收不一致"); };
export async function compareView(doc, catalog) {
  const pages = [];
  let offset = 0;
  do {
    const page = await catalog.list({ mode: "browse", offset });
    pages.push(page);
    offset = page.nextOffset;
  } while (offset !== null);
  ensure(pages.flatMap(page => page.items).length === pages[0].total);
  const queries = [{mode:"hot"}, {q:"猫粮"}, {q:"KW2034"}, {q:"蓝氏"}];
  for (const [category, children] of doc.tree) {
    queries.push({ category });
    for (const subcategory of children) queries.push({ category, subcategory });
  }
  for (const query of queries) pages.push(await catalog.list(query));
  const details = [];
  for (const row of doc.rows) {
    const detail = await catalog.detail(row.id);
    ensure(detail.id === row.id && detail.gallery.length === row.gallery.length);
    details.push(detail);
  }
  return { pages: pages.length, cards: pages[0].total, details: details.length,
    signature: sha(JSON.stringify([pages, details])) };
}

async function probe(doc, catalog, expectedKey) {
  const { server, url } = await startStorefrontV2(catalog);
  try {
    ensure(server.address().address === "127.0.0.1");
    const get = async (path, status = 200) => {
      const res = await fetch(url + path, { redirect: "error", signal: AbortSignal.timeout(8000) });
      ensure(res.status === status);
      return Buffer.from(await res.arrayBuffer());
    };
    await get("/catalog?");
    await get("/" + expectedKey + ".json", 404);
    const view = await compareView(doc, {
      list: async params => JSON.parse(await get("/api/catalog?" + new URLSearchParams(params))),
      detail: async id => JSON.parse(await get("/api/product/" + id))
    });
    const example = doc.rows.find(row => catalog.detail(row.id).variants.length > 1);
    ensure(sha(await get("/media/thumb/" + example.id)) === example.thumb);
    for (const [n, hash] of example.gallery.entries())
      ensure(sha(await get("/media/gallery/" + example.id + "/" + n)) === hash);
    return view;
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

// Length-delimited binary frames: one manifest, then only the requested WebPs in order.
async function receive(root) {
  ensure(process.argv.length === 3 || (process.argv.length === 4 && process.argv[3] === "--daily"));
  const expectedKey = process.argv[3] === "--daily" ? dailyPin : pinned;
  ensure(/^\/tmp\/petstar-private-[A-Za-z0-9]{8}$/.test(root) &&
    fileURLToPath(new URL("../", import.meta.url)) === root + "/");
  const info = await lstat(root);
  ensure(info.isDirectory() && info.uid === process.getuid() && (info.mode & 0o777) === 0o700);
  const incoming = process.stdin[Symbol.asyncIterator]();
  let rest = Buffer.alloc(0);
  async function take(n) {
    const result = Buffer.alloc(n);
    let pos = 0;
    while (pos < n) {
      if (!rest.length) {
        const next = await incoming.next();
        ensure(!next.done);
        rest = next.value;
      }
      const copied = rest.copy(result, pos);
      pos += copied;
      rest = rest.subarray(copied);
    }
    return result;
  }
  async function frame(limit) {
    const n = (await take(4)).readUInt32BE();
    ensure(n > 0 && n <= limit);
    return take(n);
  }
  const raw = await frame(8388608);
  ensure(sha(raw) === expectedKey);
  const images = checkAuditManifest(JSON.parse(raw));
  const load = async (name, limit) => {
    const path = root + "/" + name;
    const st = await lstat(path);
    ensure(st.isFile() && st.nlink === 1 && st.uid === process.getuid() &&
      !(st.mode & 0o077) && st.size <= limit);
    return readFile(path);
  };
  const save = (name, data) => writeFile(root + "/" + name, data, { flag:"wx", mode:0o600 });
  const photo = key => load(key + ".webp", images.get(key));
  const need = [];
  for (const [key, limit] of images) {
    try { checkImage(await photo(key), key, limit); }
    catch (err) { if (err.code !== "ENOENT") throw err; need.push(key); }
  }
  const reply = obj => process.stdout.write(JSON.stringify(obj) + "\n");
  reply({ need });
  for (const key of need) {
    const bytes = await frame(images.get(key));
    checkImage(bytes, key, images.get(key));
    await save(key + ".webp", bytes);
  }
  let size = 0;
  for (const [key, limit] of images) {
    const bytes = await photo(key);
    checkImage(bytes, key, limit);
    size += bytes.length;
  }
  const name = expectedKey + ".json";
  try { await save(name, raw); } catch (err) { if (err.code !== "EEXIST") throw err; }
  const saved = await load(name, raw.length);
  ensure(sha(saved) === expectedKey);
  const doc = JSON.parse(saved);
  const view = await probe(doc, auditCatalog(doc, photo), expectedKey);
  reply({ view, size, received:need.length, files:images.size, key:expectedKey });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await receive(process.argv[2]); }
  catch (err) { console.error("验收中止", err.code ?? err.name, err.stack?.match(/receive\.mjs:\d+/)?.[0]); process.exitCode = 1; }
  finally { process.stdin.destroy(); }
}
