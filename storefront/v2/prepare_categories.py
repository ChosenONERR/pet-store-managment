"""One-off local candidate from the audited 12 December download, never a live importer."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import warnings

from openpyxl import load_workbook
from read_source import read_source
from import_catalog import build_snapshot
from rehearse_gallery_sync import rehearse_gallery_sync


def encode(value):
    return (json.dumps(value, ensure_ascii=False, separators=(",", ":")) + "\n").encode()


def main():
    root = Path(__file__).resolve().parents[2] / "outputs/customer_storefront_preview"
    out = root / "shop_cart_20261212"
    if out.resolve() != out or not out.is_dir():
        raise ValueError("验收目录无效")
    source = (out / "2026-12-12_124338_店内分类.xlsx").read_bytes()
    groups = (root / "reviewed_variant_groups.json").read_bytes()
    if (sha256(source).hexdigest() != "de26a6b5a60eb93bbe37fa8465e49c0faf58ee589c16da4594fdbe403c68753a"
            or sha256(groups).hexdigest() != "656d82d119f619bfc8e99e75666eb7108d27b5330ea4c28fcb4c85697106b74a"):
        raise ValueError("下载或归组文件已变更")
    tree = json.loads((out / "category_tree.json").read_bytes())
    paths = {parent + ">" + sub for parent, children in tree for sub in children}
    if len(tree) != 25 or len(paths) != 163:
        raise ValueError("分类树不完整")
    paths.update(parent for parent, children in tree if not children)
    active = read_source(source)
    if any(not row.get("paths") or not set(row["paths"]) <= paths for row in active):
        raise ValueError("在售规格含未核对的店内分类")
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", message="Workbook contains no default style")
        book = load_workbook(BytesIO(source), read_only=True, keep_links=False)
    try:
        sheet = book["商品下载"]
        sheet.reset_dimensions()
        rows = sheet.values
        snapshot = build_snapshot(next(rows), rows, "2026-12-12", variant_groups=json.loads(groups))
    finally:
        book.close()
    if len(active) != len(snapshot["products"]) or snapshot["stats"]["source_rows"] != 1352:
        raise ValueError("商品覆盖校验不通过")
    base = encode(snapshot)
    old = (root / "catalog_candidate_20261210_184616/storefront_snapshot_candidate.json").read_bytes()
    reviewed, report = rehearse_gallery_sync(old, base, [
        root / "gallery_intake_20261210-nH8nCq", root / "gallery_review_first_20261211-zZWZIC",
    ])
    print(snapshot["stats"], report["statuses"])
    for name, raw in [("category_base.json", base), ("category_review_all.json", encode(reviewed)),
                      ("category_photo_check_all.json", encode(report))]:
        if (out / name).is_file() and (out / name).read_bytes() == raw:
            continue
        with (out / name).open("xb") as f:
            f.write(raw)
        print(name, sha256(raw).hexdigest())


if __name__ == "__main__":
    main()
