// Stage a verified display transfer; no raw snapshots, mutable pointers or deletes.
import { sha, checkImage, checkManifest } from "./cloud_catalog.mjs";

export async function stageShelf(packet, storage) {
  const raw = Buffer.from(JSON.stringify(packet.doc));
  const revision = sha(raw);
  if (revision !== packet.key) throw Error("清单摘要不一致");
  const images = checkManifest(JSON.parse(raw));
  for (const [key,limit] of images) checkImage(await packet.image(key),key,limit);
  let uploaded = 0;
  async function verify(path, key, bytes) {
    let saved = await storage.read(path);
    // Only explicit absence allows creation. Never overwrite a conflicting object.
    if (saved === null) {
      await storage.create(path,bytes);
      uploaded++;
      saved = await storage.read(path);
    }
    if (!Buffer.isBuffer(saved) || sha(saved) !== key) throw Error("云端回读不一致");
  }
  for (const [key,limit] of images) {
    const bytes = Buffer.from(await packet.image(key));
    checkImage(bytes,key,limit);
    await verify("shelf/images/"+key+".webp",key,bytes);
  }
  await verify("shelf/catalog/"+revision+".json",revision,raw);
  return {revision,images:images.size,uploaded};
}
