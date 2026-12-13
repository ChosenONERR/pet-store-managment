"""Apply the owner's explicit all-yes decision to the verified 12 December workbook only."""
from base64 import b64decode
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import sys

from openpyxl import load_workbook

from catalog_gallery import PREVIEW
from photo_review import SHEET, read_decisions, review_rows, workbook_row
from prepare_shop_review import check_batch, read_pinned, visible, write_new


def approve():
    base = read_pinned("category_base.json", "481aa4acee65bd0f68eaa7a5a32555a7f7f3a26fb0f07e5cc41263ae0faf47ad")
    current = read_pinned("category_review_all.json", "f3e9f7569967afe39d40b5e3ed8f7dbd83f0333955ca7b8fa8504124a6c3adea")
    available = {p["id"]: p for p in current["products"] if visible(p) and not p.get("photo")}
    book_bytes = (PREVIEW / "宠速星商品图集审核-20261212.xlsx").read_bytes()
    digest = sha256(book_bytes).hexdigest()
    if digest != "8c469a8d22026959c7ed78a367c6d0db6236a6e373f0ba87c5a52b6adcd6c691":
        raise ValueError("不是店主本次确认的审核表版本。")
    decisions = read_decisions(BytesIO(book_bytes))
    book = load_workbook(BytesIO(book_bytes))
    try:
        thumbnails = {}
        for image in book[SHEET]._images:
            cell = image.anchor._from
            if cell.col != 4 or cell.row in thumbnails:
                raise ValueError("首图位置异常。")
            thumbnails[cell.row] = image._data()
    finally:
        book.close()
    if len(thumbnails) != 761 or len(decisions) != 761:
        raise ValueError("审核范围发生变化。")
    expected = {}
    for index, (code, name, spec, _, choice, _, sku, proof) in enumerate(decisions, 5):
        if sku in expected or sku not in available or choice not in (None, "挂这张"):
            raise ValueError("存在冲突、重复或无效的审核决定。")
        expected[sku] = (code, name, spec or "", proof, thumbnails[index])
    batches = {}
    approved = {}
    records = []
    for directory in sorted(PREVIEW.glob("gallery_check_20261212-*")):
        _, _, fingerprint = check_batch(directory, base, available)
        batches[directory.name] = fingerprint
        for entry in json.loads((directory / "gallery_manifest.json").read_bytes())["products"]:
            records.append((directory, entry))
    if len(batches) != 25 or len(records) != len(expected) or {e["id"] for _, e in records} != expected.keys():
        raise ValueError("审核表与图集规格不一致。")

    def recalculate(record):
        directory, entry = record
        [row] = review_rows(base, {"version": 2, "products": [entry]}, directory)
        png = b64decode(workbook_row(row)["thumbnail"].split(",", 1)[1])
        if (row["code"], row["name"], row["spec"], row["token"], png) != expected[row["id"]]:
            raise ValueError("商品、图序、来源或首图变化，停止整批挂图。")
        return row

    with ThreadPoolExecutor(max_workers=6) as pool:
        for row in pool.map(recalculate, records):
            approved[row["id"]] = {"photo": row["thumbnail"], "gallery": row["gallery"]}
            if len(approved) % 50 == 0:
                print("verified", len(approved), flush=True)
    for item in current["products"]:
        if item["id"] in approved:
            item.update(approved[item["id"]])
    out = PREVIEW / "shop_approved_20261212"
    out.mkdir()
    write_new(out / "approval.json", {"workbook": digest, "decision": "挂这张",
              "source": "店主明确确认审核表全部行", "ids": list(expected), "batches": batches})
    write_new(out / "reviewed.json", current)
    print("approved", len(approved), sum(len(row["gallery"]) for row in approved.values()))


if __name__ == "__main__":
    if sys.argv[1:] != ["--owner-approved-761"]:
        raise SystemExit("仅限 12 月 12 日 761 项明确审批，不可盲目重跑。")
    approve()
