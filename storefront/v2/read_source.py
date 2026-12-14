"""Read the verified local inventory export; never write or fetch anything."""

from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import sys
import unicodedata
import warnings

from openpyxl import load_workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from import_catalog import clean, integer, positive_money


HEADERS = ("sku_id", "商品名称", "规格名称", "店内码/货号", "价格", "库存", "起购数", "售卖状态", "是否过期", "折扣价", "月售")
CATEGORY_HEADERS = ("店内分类", "所处店内分类数量")


def category_paths(text, count):
    paths = [clean(part) for part in clean(text).split("；")]
    if (len(paths) != integer(count) or len(set(paths)) != len(paths)
            or any(not re.fullmatch(r"[^>；]{1,48}(?:>[^>；]{1,48})?", path) for path in paths)):
        raise ValueError("invalid store category paths")
    return paths


def read_source(payload, *, identities=None):
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", message="Workbook contains no default style")
        book = load_workbook(BytesIO(payload), read_only=True, data_only=False, keep_links=False)
    try:
        sheet = book["商品下载"]
        sheet.reset_dimensions()  # The export's recorded dimension omits all but column A.
        records = sheet.iter_rows()
        headers = [clean(cell.value) for cell in next(records, ())]
        if any(headers.count(key) != 1 for key in HEADERS):
            raise ValueError("missing or duplicate inventory headers")
        extra = CATEGORY_HEADERS if any(key in headers for key in CATEGORY_HEADERS) else ()
        if any(headers.count(key) != 1 for key in extra):
            raise ValueError("missing or duplicate category headers")
        columns = [headers.index(key) for key in HEADERS + extra]
        seen, result = set(), []
        for line, record in enumerate(records, 2):
            cells = [record[i] if i < len(record) else None for i in columns]
            values = [cell.value if cell is not None else None for cell in cells]
            sku_cell, name, spec, code, price, quantity, minimum, state, expiry, discount, sales, *tags = values
            sku = clean(sku_cell)
            if not any(clean(value) for value in values) or (line == 2 and sku.startswith("平台根据商品")):
                continue
            # Do not use cached formula values, guessed or imprecise numeric identifiers.
            if (not re.fullmatch(r"[0-9]{6,24}", sku) or sku in seen
                    or (not isinstance(sku_cell, str) and (type(sku_cell) is not int or sku_cell >= 10**15))
                    or any(cell is not None and cell.data_type in {"f", "e"} for cell in cells)):
                raise ValueError("invalid or duplicate inventory record")
            seen.add(sku)
            paths = category_paths(*tags) if tags else None
            if identities is not None:
                identities[sku] = (clean(name), clean(spec), clean(code))
            if clean(state) != "售卖中" or clean(expiry) not in ("", "未过期", "否", "未", "0"):
                continue
            if not clean(name):
                raise ValueError("missing inventory name")
            code_match = re.fullmatch(r"(?:kw)?([0-9]{4})", unicodedata.normalize("NFKC", clean(code)), re.I)
            original = positive_money(price)
            # Owner's independent shop price, not a claim about platform eligibility.
            minimum = integer(minimum)
            offer = positive_money(discount)
            result.append({
                "skuId": sku, "name": clean(name), "spec": clean(spec),
                "code": code_match[1] if code_match else None, "originalPrice": float(original) if original else None,
                "quantity": integer(quantity), "minimum": minimum,
                "shopDiscount": float(offer) if offer and minimum == 1 else None, "monthlySales": integer(sales),
                "tierDiscount": float(offer) if offer and minimum and minimum > 1 else None,
                "noPromotion": clean(discount) == "无",
                "paths": paths,
            })
        if not result:
            raise ValueError("empty inventory export")
        return result
    finally:
        book.close()


def main(path, expected_hash):
    # Hash and parse the same in-memory bytes, so replacing the path between checks cannot change the input.
    limit = 16 * 1024 * 1024
    with Path(path).open("rb") as source:
        payload = source.read(limit + 1)
    if len(payload) > limit or sha256(payload).hexdigest() != expected_hash:
        return 2
    print(json.dumps(read_source(payload), ensure_ascii=False, allow_nan=False))
    return 0


if __name__ == "__main__":
    try:
        status = main(*sys.argv[1:])
    except Exception:
        # No paths, raw workbook cells or private identifiers in process diagnostics.
        status = 1
    sys.exit(status)
