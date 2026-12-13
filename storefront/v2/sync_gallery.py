"""Bind a private gallery batch to an independently verified catalog export."""
from base64 import b64decode
from hashlib import sha256
import json
import re

from photo_review import checked_identity
from catalog_gallery import MAX_GALLERY_IMAGES, PREVIEW, read_images
from gallery_delta import digest, identity, manifest
from prepare_shop_review import visible

BASE = "gallery_delta-1ei237th"
REFERENCE_SHA = "de26a6b5a60eb93bbe37fa8465e49c0faf58ee589c16da4594fdbe403c68753a"
REFERENCE_BINDING = ["2026-12-12", REFERENCE_SHA]
BATCH = re.compile(r"gallery_fetch-[a-z0-9_]{8}")
HASH = re.compile(r"[a-f0-9]{64}")


def baseline():
    raw = (PREVIEW / BASE / "baseline.json").read_bytes()
    if sha256(raw).hexdigest() != "835364b275b31ba2319f9dbceaabdec4545ed299a1e710da59e2c9858cfa9ae3":
        raise ValueError("图集基准已变")
    return json.loads(raw)


def matches_base(row, versions, base):
    sku = row["id"]
    return (base["products"].get(sku) == identity(row)
            and versions == base["approved"].get(sku, {}).get("images"))


def store_webp(directory, uri, limit):
    raw = b64decode(uri.removeprefix("data:image/webp;base64,"), validate=True)
    if not 20 <= len(raw) <= limit:
        raise ValueError("图片超出本机展示限制")
    key = sha256(raw).hexdigest()
    path = directory / (key + ".webp")
    if not path.exists():
        with path.open("xb") as stream:
            stream.write(raw)
    if digest(directory, path.name) != key:
        raise ValueError("展示图回读不符")
    return key


def prepare_display(directory, row, versions, base, rendered):
    if matches_base(row, versions, base):
        return "base"
    keys = []
    for version in versions:
        if version not in rendered:
            filename = version + ".img"
            if digest(directory, filename) != version:
                raise ValueError("原图内容已变")
            thumb, [image] = read_images([filename], directory)
            rendered[version] = (store_webp(directory, thumb, 256 * 1024),
                                 store_webp(directory, image, 1024 * 1024))
        keys.append(rendered[version])
    return {"thumb": keys[0][0], "images": [image for _, image in keys]}

def display_digest(binding, entry):
    fields = [binding, entry["id"], entry["versions"], entry["display"]]
    return sha256(json.dumps(fields, sort_keys=True).encode()).hexdigest()


def category_digest(binding, categories):
    return sha256(json.dumps([binding, categories], sort_keys=True).encode()).hexdigest()


def gallery_updates(snapshot, binding, batches, *, category_block=None):
    rows = {p["id"]: p for p in snapshot["products"] if visible(p)}
    base = baseline()
    updates, seen = {}, set()
    for name in batches:
        if not BATCH.fullmatch(name):
            raise ValueError("图集批次名无效")
        directory = PREVIEW / name
        raw, entries = manifest(directory)
        legacy = (binding == REFERENCE_BINDING and name == "gallery_fetch-vwjc2wc0"
                  and sha256(raw).hexdigest() == "fab94ec6240de1f54added7e8c3ee3f500e6dbc5291a12ab107ffe3d39dd5139")
        data = json.loads(raw)
        if not legacy and data.get("binding") != binding:
            raise ValueError("图集与商品导出不属于同一批次")
        if "categories" in data or "categoryDigest" in data:
            block = data.get("categories")
            if (not block or category_block is None or category_block
                    or data.get("categoryDigest") != category_digest(binding, block)):
                raise ValueError("分类重复、损坏或未绑定可信交付")
            category_block.update(block)
        for entry in entries:
            checked_identity(rows, entry, "图集")
            sku = entry["id"]
            if sku in seen or "source" in entry:
                raise ValueError("同批规格重复或来源不唯一")
            seen.add(sku)
            if entry.get("complete") is False and entry.get("images") is None:
                continue
            versions = entry.get("versions")
            if (entry.get("complete") is not True or not isinstance(versions, list)
                    or len(versions) > MAX_GALLERY_IMAGES
                    or any(not HASH.fullmatch(h) for h in versions)
                    or entry["images"] != [h + ".img" for h in versions]
                    or any(digest(directory, h + ".img") != h for h in versions)):
                raise ValueError("图集原图或顺序不符")
            if not legacy and entry.get("displayDigest") != display_digest(binding, entry):
                raise ValueError("图集展示顺序校验失败")
            display = "base" if legacy else entry["display"]
            if display == "base" and versions and matches_base(rows[sku], versions, base):
                updates[sku] = "base"
            elif not versions and display is None:
                updates[sku] = None
            elif (isinstance(display, dict) and HASH.fullmatch(display["thumb"])
                  and isinstance(display["images"], list) and len(display["images"]) == len(versions)
                  and all(HASH.fullmatch(h) for h in display["images"])):
                updates[sku] = {"batch": name, "thumb": display["thumb"], "images": display["images"]}
            else:
                raise ValueError("图集与展示图不符")
    return updates, {"checked": len(seen), "retry": len(seen) - len(updates),
                     "unread": len(rows) - len(seen), "cleared": sum(v is None for v in updates.values())}

