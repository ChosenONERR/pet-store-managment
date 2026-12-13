"""Check live product membership against the night export and sealed local preview."""
from argparse import ArgumentParser
from collections import Counter, defaultdict
from hashlib import sha256
import json
import unicodedata

from read_meituan_gallery import PREVIEW, clean, collect, compare_list, merchant
from check_night import load_night


def sealed_reference(reference):
    _, snapshot, rows = reference
    folder = PREVIEW / "sync_versions" / snapshot["date"]
    path, = folder.iterdir()
    if path.resolve(strict=True) != path or not path.is_file() or path.stat().st_size > 4194304:
        raise ValueError("留存文件异常")
    raw = path.read_bytes()
    digest = sha256(raw).hexdigest()
    payload = json.loads(raw)
    if (path.name != digest + ".json" or payload["chain"] != []
            or payload["snapshot"] != snapshot or payload["sourceRows"] != list(rows.values())):
        raise ValueError("留存版与基准不符")
    return digest


def select_groups(items, active, reference, paths):
    audit, snapshot, old = reference
    indexed = {p["id"]: p for p in snapshot["products"]}
    parents = defaultdict(list)
    codes = defaultdict(set)
    if not active.keys() <= items.keys() or active.keys() != paths.keys():
        raise ValueError("在售规格覆盖不完整")
    for sku, (product, spec) in items.items():
        parent = product["id"]
        if type(parent) is not int or not 0 < parent < 2**53 or str(spec["id"]) != sku:
            raise ValueError("商品归属异常")
        if sku in active or sku in old:
            parents[parent].append(sku)
        if sku in active and active[sku]["code"]:
            codes[active[sku]["code"]].add(parent)
    groups, reasons = [], Counter()
    fields = ("name", "spec", "code", "quantity", "minimum", "originalPrice", "shopDiscount")
    for members in parents.values():
        if len(members) < 2:
            continue
        if any(k not in old or k not in active for k in members):
            reasons["membershipChanged"] += 1
            continue
        if any(any(old[k][f] != active[k][f] for f in fields)
               or clean(audit.specs[k].code) != clean(items[k][1].get("code"))
               or set(old[k]["paths"] or []) != set(paths[k]) for k in members):
            reasons["batchChanged"] += 1
            continue
        singles = [k for k in members if active[k]["minimum"] == 1]
        if len(singles) < 2:
            reasons["noSecondSingle"] += 1
            continue
        if any(indexed[k].get("singleAlternativeId") or indexed[k].get("groupId") for k in singles):
            reasons["alreadyLinked"] += 1
            continue
        labels = {"".join(unicodedata.normalize("NFKC", old[k]["spec"] or "").split()).casefold()
                  for k in singles}
        if "" in labels or len(labels) != len(singles):
            reasons["ambiguous"] += 1
            continue
        groups.append(sorted(singles))
    return sorted(groups), dict(eligible=len(groups), members=sum(map(len, groups)),
                                deferred=dict(reasons), sharedCodes=sum(len(v) > 1 for v in codes.values()))


def check(day):
    identities, tree, categories = {}, [], {}
    reference, night, _ = load_night(day, identities=identities)
    digest = sealed_reference(reference)
    with merchant() as evaluate:
        items, total, pages = collect(evaluate, categories=tree)
    report = compare_list(identities, night[2], reference[2], items, tree, categories=categories)
    print(json.dumps(dict(products=total, pages=pages, specs=len(items), comparison=report)))
    if not report["complete"]:
        return False
    groups, counts = select_groups(items, night[2], reference, categories["paths"])
    print(json.dumps(counts))
    if not groups:
        return False
    record = dict(version=1, businessDay=day, date=reference[1]["date"], digest=digest, groups=groups)
    data = json.dumps(record, separators=(",", ":")).encode()
    path = PREVIEW / ("variant_check_" + sha256(data).hexdigest() + ".json")
    try:
        with path.open("xb") as out:
            out.write(data)
    except FileExistsError:
        if path.resolve(strict=True) != path or path.read_bytes() != data:
            raise ValueError("规格文件异常")
    print(path.name)
    return True


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--business-day", required=True)
    args = parser.parse_args()
    try:
        if not check(args.business_day):
            parser.exit(2, "没有可安全归组的完整核对结果。\n")
    except Exception as error:
        import traceback
        frame = traceback.extract_tb(error.__traceback__)[-1]
        parser.exit(1, f"核对停止：{type(error).__name__} ({frame.name}:{frame.lineno})。\n")
