"""Offline, 12 December storefront candidate review. Never attaches or approves images."""
from argparse import ArgumentParser
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
import re
from tempfile import mkdtemp

from catalog_gallery import PREVIEW
from photo_review import CHOICES, HEADERS, SHEET, review_rows, workbook_row


def write_new(path, data):
    with path.open("x", encoding="utf-8") as stream:
        json.dump(data, stream, ensure_ascii=False, separators=(",", ":"))


def read_pinned(name, expected):
    data = (PREVIEW / "shop_cart_20261212" / name).read_bytes()
    if sha256(data).hexdigest() != expected:
        raise ValueError("基础快照变化，不能复用本批审核。")
    return json.loads(data)


def visible(p):
    return not p.get("singleAlternativeId") and not (p.get("groupId") and p.get("minimum", 1) > 1)


def check_batch(directory, base, available):
    if (directory.resolve(strict=True) != directory or directory.parent != PREVIEW
            or not re.fullmatch(r"gallery_check_20261212-[\w-]{6}", directory.name)):
        raise ValueError("必须指定本地验收批次目录。")
    raw = (directory / "gallery_manifest.json").read_bytes()
    evidence = (directory / "checks.json").read_bytes()
    manifest, checks = json.loads(raw), json.loads(evidence)
    entries = manifest["products"]
    if manifest["version"] != 2 or not 1 <= len(entries) <= 40:
        raise ValueError("清单版本或规格数量异常。")
    fingerprint = sha256(raw + b"\0" + evidence).hexdigest()
    ids = set()
    for item, proof in zip(entries, checks, strict=True):
        sku = item["id"]
        if sku in ids or sku not in available or proof["id"] != sku or not item["images"]:
            raise ValueError("规格重复、已审核、不可展示或缺图。")
        ids.add(sku)
        for filename, digest in zip(item["images"], proof["sha256"], strict=True):
            if not re.fullmatch(r"[0-9]+-[0-9]{2}\.(jpg|png|webp)", filename):
                raise ValueError("图片文件名异常。")
            source = directory / filename
            if source.resolve(strict=True) != source or sha256(source.read_bytes()).hexdigest() != digest:
                raise ValueError("本地图集已变化。")
    cache = directory / "checked_rows.json"
    if cache.exists():
        data = json.loads(cache.read_bytes())
        rows = data["rows"]
        if data["fingerprint"] != fingerprint or len(rows) != len(entries):
            raise ValueError("旧校验与本批不一致。")
        for row, entry in zip(rows, entries, strict=True):
            if (not row.get("thumbnail") or not row.get("token")
                    or any(row[k] != entry[k] or row[k] != available[entry["id"]][k]
                           for k in ("id", "name", "code", "spec"))):
                raise ValueError("首图或商品身份异常。")
    else:
        def convert(item):
            [row] = review_rows(base, {"version": 2, "products": [item]}, directory)
            if not row["thumbnail"] or len(row["gallery"]) != len(item["images"]):
                raise ValueError("图集存在重复或无首图。")
            return workbook_row(row)

        with ThreadPoolExecutor(max_workers=3) as pool:
            rows = list(pool.map(convert, entries))
        write_new(cache, {"fingerprint": fingerprint, "rows": rows})
    return rows, checks, fingerprint


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("batches", type=Path, nargs="+")
    parser.add_argument("--combine", action="store_true")
    args = parser.parse_args()
    base = read_pinned("category_base.json", "481aa4acee65bd0f68eaa7a5a32555a7f7f3a26fb0f07e5cc41263ae0faf47ad")
    current = read_pinned("category_review_all.json", "f3e9f7569967afe39d40b5e3ed8f7dbd83f0333955ca7b8fa8504124a6c3adea")
    products = [p for p in current["products"] if visible(p)]
    available = {p["id"]: p for p in products if not p.get("photo")}
    candidates, index = {}, {}
    names = defaultdict(set)
    titles = defaultdict(set)
    for product in products:
        names[product["code"]].add(product["name"])
    for path in args.batches:
        rows, checks, fingerprint = check_batch(path.absolute(), base, available)
        for row, proof in zip(rows, checks, strict=True):
            if row["id"] in candidates:
                raise ValueError("跨批次重复规格。")
            candidates[row["id"]] = (row, proof)
            titles[proof["sha256"][0]].add(row["name"])
        index[path.name] = fingerprint
        print(path.name, len(rows), flush=True)
    if not args.combine:
        return
    expected = {d.name for d in PREVIEW.glob("gallery_check_20261212-*") if d.is_dir()}
    if set(index) != expected:
        raise ValueError("还有未核对的批次，不能提前合并。")
    ordered = []
    for sku, (row, proof) in candidates.items():
        notes = []
        if not available[sku]["inStock"]:
            notes.append("暂时缺货")
        if len(names[row["code"]]) > 1:
            notes.append("货号也用于其他商品")
        if len(titles[proof["sha256"][0]]) > 1:
            notes.append("其他品名也用这张首图")
        if notes:
            row["reason"] += "。" + "。".join(notes)
        ordered.append(row)
    ordered.sort(key=lambda r: (not available[r["id"]]["inStock"], r["name"], r["spec"], r["id"]))
    out = Path(mkdtemp(prefix="shop_review_20261212-", dir=PREVIEW))
    write_new(out / "review_index.json", {"batches": index, "missing": [
        p for sku, p in available.items() if sku not in candidates]})
    write_new(out / "photo_review_input.json", {
        "date": base["date"], "sheet": SHEET, "headers": HEADERS,
        "choices": CHOICES, "rows": ordered,
    })
    print(out.name, len(ordered), len(available) - len(ordered))


if __name__ == "__main__":
    main()
