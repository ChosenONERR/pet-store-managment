"""Attach a small, verified local product-gallery sample to the full-store preview."""
from argparse import ArgumentParser
from base64 import b64encode
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import tempfile

from PIL import Image, ImageOps


PREVIEW = Path(__file__).resolve().parents[1] / "outputs/customer_storefront_preview"
MAX_FILE_BYTES = 8 * 1024 * 1024
MAX_PIXELS = 24_000_000
MAX_GALLERY_IMAGES = 10


def webp(image, size, quality):
    preview = image.copy()
    preview.thumbnail((size, size))
    data = BytesIO()
    preview.save(data, "WEBP", quality=quality)
    return "data:image/webp;base64," + b64encode(data.getvalue()).decode("ascii")


def read_images(names, directory):
    if not isinstance(names, list) or not 1 <= len(names) <= MAX_GALLERY_IMAGES:
        raise ValueError(f"每个试跑规格须提供 1–{MAX_GALLERY_IMAGES} 张已核对的图片，主图放第一项。")
    gallery, hashes, photo = [], set(), None
    for name in names:
        if not isinstance(name, str) or not name or name in {".", ".."} or any(c in name for c in "/\\:"):
            raise ValueError("图片必须是清单所在目录的本地文件名，不能是网址或路径。")
        source = (directory / name).resolve(strict=True)
        if source.parent != directory or not source.is_file() or not 0 < source.stat().st_size <= MAX_FILE_BYTES:
            raise ValueError("图片不在清单所在目录，或文件超出试跑大小上限。")
        raw = source.read_bytes()
        digest = sha256(raw).digest()
        if digest in hashes:
            continue
        with Image.open(BytesIO(raw)) as original:
            if original.format not in {"JPEG", "PNG", "WEBP"} or original.width * original.height > MAX_PIXELS or getattr(original, "n_frames", 1) != 1:
                raise ValueError("图片类型、尺寸或帧数不符合试跑要求。")
            image = ImageOps.exif_transpose(original).convert("RGB")
            if photo is None:
                photo = webp(image, 240, 82)
            gallery.append(webp(image, 880, 84))
        hashes.add(digest)
    return photo, gallery


def build_photo_pilot(snapshot, manifest, directory):
    entries = manifest.get("products") if isinstance(manifest, dict) and manifest.get("version") == 1 else None
    if not isinstance(entries, list) or not 1 <= len(entries) <= 12:
        raise ValueError("本地试跑清单须提供 1–12 个已核对的规格。")
    products = [dict(item) for item in snapshot["products"]]
    by_id = {item["id"]: item for item in products}
    if len(by_id) != len(products):
        raise ValueError("库存快照存在重复规格 ID，停止配图。")
    seen, image_count = set(), 0
    for item in entries:
        if not isinstance(item, dict):
            raise ValueError("每个配图项目必须是一个规格清单。")
        sku = item.get("id")
        if not isinstance(sku, str) or sku in seen or sku not in by_id:
            raise ValueError("清单含未匹配或重复的规格 ID。")
        product = by_id[sku]
        if (product.get("singleAlternativeId") or not isinstance(item.get("code"), str)
                or not isinstance(item.get("spec"), str) or product.get("code") != item["code"]
                or product.get("spec") != item["spec"]):
            raise ValueError(f"规格 {sku} 的货号或规格已变，或属于隐藏的批量档，不附图。")
        photo, gallery = read_images(item.get("images"), directory)
        product["photo"], product["gallery"] = photo, gallery
        seen.add(sku)
        image_count += len(gallery)
    return {**snapshot, "products": products}, {"matched": len(seen), "photos": image_count}


def main():
    args = ArgumentParser(description=__doc__)
    args.add_argument("manifest", type=Path)
    path = args.parse_args().manifest.resolve(strict=True)
    raw = (PREVIEW / "storefront_snapshot.json").read_bytes()
    snapshot = json.loads(raw)
    if snapshot.get("version") != 1:
        raise ValueError("商品快照版本未支持。")
    enriched, counts = build_photo_pilot(snapshot, json.loads(path.read_text(encoding="utf-8")), path.parent)
    enriched["photoPilotSource"] = sha256(raw).hexdigest()
    payload = json.dumps(enriched, ensure_ascii=False, separators=(",", ":"))
    # The offline HTML is self-contained; don't let this pilot grow into a full-store bundle.
    if len(payload.encode("utf-8")) > 14 * 1024 * 1024:
        raise ValueError("试跑文件超过大小上限；全量图集应改为分文件加载。")
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=PREVIEW, suffix=".tmp", delete=False) as temp:
        temp.write(payload)
    os.replace(temp.name, PREVIEW / "storefront_snapshot_photo_pilot.json")
    print(json.dumps(counts))


if __name__ == "__main__":
    main()
