"""Build a private v2 candidate from a verified export; never fetch or publish."""
from argparse import ArgumentParser
from datetime import datetime, timezone
from hashlib import sha256
from io import BytesIO
import json
import re
import sys
import warnings

from openpyxl import load_workbook

from read_source import read_source
from sync_gallery import REFERENCE_BINDING, REFERENCE_SHA, gallery_updates
from audit_catalog_exports import Batch, compare_exports, scan_rows
from catalog_gallery import PREVIEW
from gallery_delta import identity, visible
from import_catalog import build_snapshot, clean
from rehearse_catalog_sync import parse_snapshot
from verify_catalog_delivery import local_path, read_receipt, verify_delivery


SHOP = PREVIEW / "shop_cart_20261212"
REFERENCE = SHOP / "2026-12-12_124338_店内分类.xlsx"
PRIOR = PREVIEW / "catalog_scope_probe_20261211_094958/2026-12-11 美团导出商品库存情况.xlsx"


def pinned(path, expected):
    with path.open("rb") as stream:
        raw = stream.read(16 * 1024 * 1024 + 1)
    if len(raw) > 16 * 1024 * 1024 or sha256(raw).hexdigest() != expected:
        raise ValueError("本地文件与校验指纹不符。")
    return raw


def read_batch(raw, day, groups, *, identities=None):
    audit = Batch("inventory", day=datetime.fromisoformat(day).date())
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", message="Workbook contains no default style")
        book = load_workbook(BytesIO(raw), read_only=True, data_only=False, keep_links=False)
    try:
        sheet = book["商品下载"]
        declared = sheet.max_row
        sheet.reset_dimensions()
        scan_rows(audit, sheet.values)
        if audit.issues or not audit.comparable or (declared and audit.last_line < declared):
            raise ValueError("原表不完整或库存、价格、状态等存在异常。")
        values = sheet.values
        snapshot = build_snapshot(next(values), values, day, variant_groups=groups)
    finally:
        book.close()
    _, products = parse_snapshot(json.dumps(snapshot).encode())
    source = {item["skuId"]: item for item in read_source(raw, identities=identities)}
    if products.keys() != source.keys() or audit.source_rows != snapshot["stats"]["source_rows"]:
        raise ValueError("原表和候选快照的规格覆盖不一致。")
    for sku, row in source.items():
        product = products[sku]
        if (any(row[k] != product[k] for k in ("code", "name", "spec"))
                or row["quantity"] is None or (row["quantity"] > 0) != product["inStock"]):
            raise ValueError("原表和候选快照的身份或库存不一致。")
    return audit, snapshot, source


def categories(tree, previous, current):
    # A regular nightly export may omit both category columns. Do not guess by shelf code.
    order = {parent: list(children) for parent, children in tree}
    retained = pending = 0
    for sku, row in current.items():
        if row["paths"] is None:
            prior = previous.get(sku)
            if (prior and prior["paths"] and prior["paths"] != ["待分类"]
                    and all(row[k] == prior[k] for k in ("name", "spec", "code"))):
                row["paths"] = prior["paths"]
                retained += 1
            else:
                row["paths"] = ["待分类"]
                pending += 1
        for path in row["paths"]:
            parent, _, child = path.partition(">")
            children = order.setdefault(parent, [])
            if child and child not in children:
                children.append(child)
    return list(order.items()), retained, pending


def advance(before, after, tree):
    old, _, previous = before
    new, snapshot, current = after
    diff = compare_exports(old, new)
    if diff.issues or not diff.ran or 5 * len(previous.keys() & current.keys()) < 4 * len(previous):
        raise ValueError("日期倒退、缺失旧规格或在售覆盖异常，保留上一版。")
    common = previous.keys() & current.keys()
    fields = ("name", "spec", "code", "quantity", "originalPrice", "shopDiscount", "monthlySales",
              "minimum", "tierDiscount", "noPromotion")
    changed = {key: sum(previous[i][key] != current[i][key] for i in common) for key in fields}
    tree, retained, pending = categories(tree, previous, current)
    report = {"from": old.day.isoformat(), "to": snapshot["date"], "total": new.source_rows,
              "active": len(current), "new": len(diff.candidates), "up": len(diff.up), "down": len(diff.down),
              "changed": changed, "retainedPaths": retained, "pendingPaths": pending}
    return tree, report


def carry(baseline, products, changed_codes=()):
    rows = {p["id"]: identity(p) for p in products if visible(p)}
    same = {sku for sku, row in rows.items() if baseline["products"].get(sku) == row}
    same.difference_update(changed_codes)
    return {sku: item for sku, item in baseline["approved"].items()
            if sku in same and item["source"] in same}


def photo_reference(products):
    # Only these two manifests reference other SKUs in the frozen 12 December view.
    # The JS loader checks that view's digest and only reuses actual existing images.
    rows = {p["id"]: identity(p) for p in products if visible(p)}
    links = {sku: {"source": sku} for sku in rows}
    for name, digest in (
        ("gallery_review_first_20261211-zZWZIC", "985c849950b32d567c473caeb38d22b5983e4999afe05c54deb18c4c34501a83"),
        ("gallery_check_20261212-nPinaw", "420e8ce9538c724aeb38bbcf2b23e72b1cdc547cf5da185bba464fa07173fd55"),
    ):
        for entry in json.loads(pinned(PREVIEW / name / "gallery_manifest.json", digest))["products"]:
            if entry["id"] in rows and "source" in entry:
                links[entry["id"]] = {"source": entry["source"]["id"]}
    return {"products": rows, "approved": links}


def reference_batch():
    groups = json.loads(pinned(PREVIEW / "reviewed_variant_groups.json",
                               "656d82d119f619bfc8e99e75666eb7108d27b5330ea4c28fcb4c85697106b74a"))
    reference = pinned(REFERENCE, REFERENCE_SHA)
    return groups, read_batch(reference, "2026-12-12", groups)


def reference_tree():
    return json.loads(pinned(SHOP / "category_tree.json",
                            "ea9c467cc44f10341852375e6ab099be8f17af37a3e32601cabd21ad58940580"))


def apply_categories(source, block, report):
    tree, paths = block["tree"], block["paths"]
    labels, allowed = set(), set()
    for parent, children in tree:
        if (not isinstance(children, list) or parent in labels or len(set(children)) != len(children)
                or any(not re.fullmatch(r"[^>；\r\n]{1,48}", label) or clean(label) != label
                       for label in (parent, *children))):
            raise ValueError("分类树不完整")
        labels.add(parent)
        allowed.update([parent + ">" + child for child in children] or [parent])
    if not labels or paths.keys() != source.keys():
        raise ValueError("分类覆盖不符")
    from_export = report["retainedPaths"] + report["pendingPaths"] == 0
    for sku, row in source.items():
        observed = paths[sku]
        if (not isinstance(observed, list) or not observed or not set(observed) <= allowed
                or len(set(observed)) != len(observed)
                or (from_export and set(row["paths"]) != set(observed))):
            raise ValueError("分类路径不一致")
    if not from_export:
        for sku, row in source.items():
            row["paths"] = paths[sku]
    report.update(retainedPaths=0, pendingPaths=0, verifiedPaths=len(source))
    return tree


def verified_parents(audit, block):
    parents = block.get("skuParents")
    if (not isinstance(parents, dict) or parents.keys() != audit.specs.keys()
            or any(not isinstance(key, str) or not re.fullmatch(r"[a-f0-9]{64}", key)
                   for key in parents.values())):
        raise ValueError("批次未覆盖全部规格的商品归属，保留上版。")
    return dict(sorted(parents.items()))


def candidate(deliveries, *, gallery_codes=None, galleries=(), identities=None):
    groups, batch = reference_batch()
    tree = reference_tree()
    baseline = photo_reference(batch[1]["products"])
    reports = []
    chain = []
    if not deliveries:
        old = pinned(PRIOR, "7593f0a554aa215e5cd738799f888f038e3f90aaae6ee89eca95ed95a10ea42b")
        tree, report = advance(read_batch(old, "2026-12-11", groups), batch, tree)
        reports.append(report)
    for index, (receipt_path, export, day, start, end) in enumerate(deliveries):
        receipt = read_receipt(receipt_path)
        verify_delivery(receipt, export, shop_id="34264452", expected_day=day,
                        window_start=start, window_end=end, observed_at=datetime.now(timezone.utc).isoformat())
        updated = read_batch(pinned(local_path(export), receipt["sha256"]), day, groups,
                             identities=identities if index == len(deliveries) - 1 else None)
        tree, report = advance(batch, updated, tree)
        # Different non-standard source codes project to the same null shelf.
        changed_codes = {sku for sku, row in updated[2].items()
                         if row["code"] is None and sku in batch[2]
                         and clean(batch[0].specs[sku].code) != clean(updated[0].specs[sku].code)}
        prior = {p["id"]: identity(p) for p in batch[1]["products"] if visible(p)}
        carry_images = [p["id"] for p in updated[1]["products"] if visible(p)
                        and p["id"] not in changed_codes and prior.get(p["id"]) == identity(p)]
        baseline["approved"] = carry(baseline, updated[1]["products"], changed_codes)
        chain.append([day, receipt["sha256"]])
        reports.append(report)
        batch = updated
    audit, snapshot, source = batch
    # The gallery reader needs the exact source codes hidden by the public
    # four-digit projection. Never put them into the customer payload.
    if gallery_codes is not None:
        gallery_codes.update({sku: audit.specs[sku].code for sku in source})
    result = {"snapshot": snapshot, "sourceRows": list(source.values()), "tree": tree,
              "reuse": list(carry(baseline, snapshot["products"])), "reports": reports, "chain": chain}
    if chain:
        result["carryImages"] = carry_images
    if galleries:
        binding = chain[-1] if chain else REFERENCE_BINDING
        block = {} if chain else None
        result["imageUpdates"], reports[-1]["galleries"] = gallery_updates(
            snapshot, binding, galleries, category_block=block)
        if block:
            result["tree"] = apply_categories(source, block, reports[-1])
            result["skuParents"] = verified_parents(audit, block)
    return result


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--replay", action="store_true")
    mode.add_argument("--delivery", action="append", nargs=5, metavar=("RECEIPT", "EXPORT", "DAY", "START", "END"))
    parser.add_argument("--gallery", action="append", default=[])
    args = parser.parse_args()
    if sys.stdout.isatty():
        parser.exit(1, "此入口只用于内部数据传递，请使用 run.mjs --check-sync。\n")
    try:
        # Private pipe to the v2 loader. Never log rows or platform IDs.
        sys.stdout.buffer.write(json.dumps(candidate(args.delivery or [], galleries=args.gallery), ensure_ascii=False,
                                           allow_nan=False, separators=(",", ":")).encode())
    except Exception:
        parser.exit(1, "商品批次校验未通过，保留上一版。\n")
