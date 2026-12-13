"""Plan incremental reads and mirror verified local Meituan galleries into a new v2 snapshot."""
from argparse import ArgumentParser
from collections import Counter
from hashlib import sha256
import json
import re
from pathlib import Path
from tempfile import mkdtemp
from time import perf_counter

from PIL import Image
from catalog_gallery import PREVIEW, MAX_FILE_BYTES, MAX_GALLERY_IMAGES, read_images
from photo_review import checked_identity, review_rows
from prepare_shop_review import read_pinned, visible, write_new
from rehearse_catalog_sync import parse_snapshot
from rehearse_gallery_sync import MATCH_FIELDS

PILOTS = ("gallery_review_first_20261211-zZWZIC", "gallery_intake_20261210-nH8nCq")


def identity(product):
    return {key: product.get(key) for key in MATCH_FIELDS}


def local_file(directory, name):
    if not isinstance(name, str) or not name or any(c in name for c in "/\\:"):
        raise ValueError("只接受同批本地文件。")
    path = directory / name
    if path.resolve(strict=True) != path or not path.is_file():
        raise ValueError("文件路径异常。")
    return path


def digest(directory, name):
    path = local_file(directory, name)
    if not 0 < path.stat().st_size <= MAX_FILE_BYTES:
        raise ValueError("原图大小异常。")
    fingerprint = sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(65536), b""):
            fingerprint.update(chunk)
    return fingerprint.hexdigest()


def manifest(directory):
    if directory.parent != PREVIEW or directory.resolve(strict=True) != directory:
        raise ValueError("只接受本机预览根目录下的独立图集批次。")
    raw = local_file(directory, "gallery_manifest.json").read_bytes()
    data = json.loads(raw)
    if data["version"] != 2 or not 1 <= len(data["products"]) <= 40:
        raise ValueError("图集批次版本或数量异常。")
    return raw, data["products"]


def record(rows, entry, hashes):
    checked_identity(rows, entry, "目标")
    source = checked_identity(rows, entry.get("source", entry), "来源")["id"]
    if not visible(rows[source]) or not visible(rows[entry["id"]]):
        raise ValueError("隐藏规格不能进入图集比对。")
    return {"source": source, "images": hashes}


def seed():
    # Fixed owner-approved evidence only; never infer approval from today's files.
    base = read_pinned("category_base.json", "481aa4acee65bd0f68eaa7a5a32555a7f7f3a26fb0f07e5cc41263ae0faf47ad")
    prior = read_pinned("category_review_all.json", "f3e9f7569967afe39d40b5e3ed8f7dbd83f0333955ca7b8fa8504124a6c3adea")
    raw = (PREVIEW / "shop_approved_20261212" / "approval.json").read_bytes()
    if sha256(raw).hexdigest() != "6d6d5aad5dcbf18f9b62d5ed9b3c23c3b30d3c8de87090c2f7aa22ea3f45dead":
        raise ValueError("批准记录已变。")
    approval = json.loads(raw)
    rows = {p["id"]: identity(p) for p in base["products"] if visible(p)}
    approved = {}
    for name, expected in approval["batches"].items():
        directory = PREVIEW / name
        raw, entries = manifest(directory)
        proof = local_file(directory, "checks.json").read_bytes()
        if sha256(raw + b"\0" + proof).hexdigest() != expected:
            raise ValueError("批准清单指纹有变。")
        for entry, check in zip(entries, json.loads(proof), strict=True):
            sku = entry["id"]
            if sku != check["id"] or sku in approved:
                raise ValueError("批准清单规格不一致。")
            approved[sku] = record(rows, entry, check["sha256"])
    if approved.keys() != set(approval["ids"]):
        raise ValueError("批准范围异常。")
    earlier = {p["id"]: p for p in prior["products"] if visible(p) and p.get("photo")}
    for name in PILOTS:
        directory = PREVIEW / name
        for entry in manifest(directory)[1]:
            sku = entry["id"]
            if sku not in earlier:
                continue
            [candidate] = review_rows(base, {"version": 2, "products": [entry]}, directory)
            if sku in approved or candidate["gallery"] != earlier[sku]["gallery"] or candidate["thumbnail"] != earlier[sku]["photo"]:
                raise ValueError("早期图集与承接的批准版本不同。")
            approved[sku] = record(rows, entry, [digest(directory, n) for n in entry["images"]])
    if len(approved) != 785 or not earlier.keys() <= approved.keys():
        raise ValueError("已审图集不完整。")
    return {"date": base["date"], "products": rows, "approved": approved}


def resolve_assets(versions, cache, acquire):
    """Use only proven immutable version keys. None forces a fresh read for that slot."""
    result = []
    for position, version in enumerate(versions):
        if version is not None and (not isinstance(version, str) or not re.fullmatch("[a-f0-9]{64}", version)):
            raise ValueError("图片版本必须为可靠版本标识的 SHA-256，未知时用 null。")
        item = cache.get(version) if version else None
        if item is None:
            item = acquire(position)
            if version:
                cache[version] = item
        result.append(item)
    return result


def scan(rows, directories, *, replay=False, cache=None, files=None):
    observed = {}
    cache = {} if cache is None else cache
    for directory in directories:
        for entry in manifest(directory)[1]:
            sku = entry["id"]
            # Earlier pilots also contain superseded codes and hidden volume tiers.
            if replay and directory.name in PILOTS and (
                sku not in rows or rows[sku]["code"] != entry["code"]
            ):
                continue
            if sku in observed:
                raise ValueError("跨批次重复规格。")
            names = entry["images"]
            hashes = None
            if names is not None and entry.get("complete") is not False and (names or entry.get("complete") is True):
                if not isinstance(names, list) or len(names) > MAX_GALLERY_IMAGES:
                    raise ValueError("图集格式或数量异常。")
                versions = entry.get("versions", [None] * len(names))
                if not isinstance(versions, list) or len(versions) != len(names):
                    raise ValueError("图序与版本数不匹配。")

                def acquire(index):
                    name = names[index]
                    if name is None:
                        raise FileNotFoundError("缺少本地原图")
                    return (directory, name, digest(directory, name))

                try:
                    assets = resolve_assets(versions, cache, acquire)
                    hashes = [asset[2] for asset in assets]
                    if files is not None:
                        files[sku] = assets
                except OSError:
                    pass  # Missing file is not evidence of a removed image.
            observed[sku] = record(rows, entry, hashes)
    return observed


def changes(old, rows, observed):
    previous = old["products"]
    approved = old["approved"]
    counts, tasks = Counter(), []
    for sku, product in rows.items():
        before, after = approved.get(sku), observed.get(sku)
        if not before and not after and previous.get(sku) == product:
            counts["原占位"] += 1
            continue
        retry = not after or after["images"] is None
        if retry:
            status = "待补查"
        elif after["source"] != sku and observed.get(after["source"]) != after:
            status, retry = "共用来源待补查", True
        elif not after["images"]:
            if not before:
                counts["原占位"] += 1
                continue
            status = "图集已清空"
        elif sku not in previous:
            status = "新增规格"
        elif previous[sku] != product:
            status = "规格身份变化"
        elif not before:
            status = "新增图集"
        elif before["source"] != after["source"] or previous[before["source"]] != rows.get(before["source"]):
            status = "来源变化"
        elif before["images"] == after["images"]:
            counts["未变"] += 1
            continue
        elif before["images"][0] != after["images"][0]:
            status = "首图变化"
        elif Counter(before["images"]) == Counter(after["images"]):
            status = "图序变化"
        else:
            status = "图集增删或替换"
        counts[status] += 1
        action = "待补查" if retry else ("自动同步" if after["images"] else "清空")
        tasks.append({**product, "reason": status, "action": action, "candidate": after})
    counts["不再展示"] = len(previous.keys() - rows.keys())
    return counts, tasks


def cached_files(old):
    cache = {}
    for key, (batch, name, expected) in old.get("versions", {}).items():
        directory = PREVIEW / batch
        if directory.parent != PREVIEW or directory.resolve() != directory:
            raise ValueError("缓存目录异常。")
        try:
            if digest(directory, name) == expected:
                cache[key] = (directory, name, expected)
        except OSError:
            continue
    return cache


def download_plan(rows, directories, cache):
    """Before fetching bytes: request one slot per uncached immutable version."""
    seen = dict(cache)
    targets = set()
    slots = []
    for directory in directories:
        for entry in manifest(directory)[1]:
            record(rows, entry, None)
            if entry["id"] in targets:
                raise ValueError("跨批次重复规格。")
            targets.add(entry["id"])
            names = entry["images"]
            if names is None or entry.get("complete") is False:
                continue
            versions = entry.get("versions", [None] * len(names))
            if not isinstance(names, list) or len(names) > MAX_GALLERY_IMAGES or len(versions) != len(names):
                raise ValueError("图集或版本数异常。")

            def request(index):
                slots.append({"id": entry["id"], "index": index})
                return True

            resolve_assets(versions, seen, request)
    return slots


def render(assets):
    gallery = []
    for directory, name, expected in assets:
        if digest(directory, name) != expected:
            raise ValueError("原图已变，不能应用。")
        thumb, [image] = read_images([name], directory)
        if not gallery:
            photo = thumb
        gallery.append(image)
    return {"photo": photo, "gallery": gallery}


def mirror(old, rows, tasks, files):
    """Return next image index and only changed display payloads. Never modify the input."""
    current = {sku: item for sku, item in old["approved"].items()
               if old["products"][sku] == rows.get(sku)
               and old["products"][item["source"]] == rows.get(item["source"])}
    updates = {}
    for task in tasks:
        sku = task["id"]
        if task["action"] == "清空":
            current.pop(sku, None)
        elif task["action"] == "自动同步":
            assets = files[sku]
            if [a[2] for a in assets] != task["candidate"]["images"]:
                raise ValueError("候选图与原图指纹不一致。")
            try:
                updates[sku] = render(assets)
            except (ValueError, OSError, Image.DecompressionBombError):
                task["action"] = "待补查"
                continue
            current[sku] = task["candidate"]
    return current, updates


def write_view(path, raw, previous, old, current, updates):
    # Stream out one product at a time; don't encode the entire store a second time.
    base = json.loads(raw)
    if previous["date"] != old["date"] or any("photo" in p or "gallery" in p for p in base["products"]):
        raise ValueError("旧图版本日期或无图快照异常。")
    earlier = {p["id"]: p for p in previous["products"] if visible(p)}
    if {sku: identity(p) for sku, p in earlier.items()} != old["products"]:
        raise ValueError("上版图片与基线规格不一致。")
    products = base.pop("products")
    base["photoReviewSource"] = sha256(raw).hexdigest()
    with path.open("x", encoding="utf-8") as stream:
        stream.write(json.dumps(base, ensure_ascii=False)[:-1] + ',"products":[')
        for index, p in enumerate(products):
            sku = p["id"]
            if sku in current:
                src = updates[sku] if sku in updates else earlier[sku]
                if not src.get("photo") or len(src["gallery"]) != len(current[sku]["images"]):
                    raise ValueError("旧图与索引不一致。")
                p.update(photo=src["photo"], gallery=src["gallery"])
            if index:
                stream.write(",")
            json.dump(p, stream, ensure_ascii=False, separators=(",", ":"))
        stream.write("]}")

def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--seed", action="store_true", help="只从固定审批记录建立本机基线")
    parser.add_argument("--baseline", type=Path)
    parser.add_argument("--snapshot", type=Path)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--plan", action="store_true", help="采集前按有序版本清单计算需下载的位置")
    mode.add_argument("--previous-view", type=Path, help="带入上一版图集，自动生成新版本")
    parser.add_argument("--replay", action="store_true", help="只回放审批当日原图")
    parser.add_argument("batches", nargs="*", type=Path)
    args = parser.parse_args()
    if (args.plan or args.previous_view) and (args.seed or args.replay):
        parser.error("计划与自动同步仅用于当日批次。")
    if args.seed and not any([args.baseline, args.snapshot, args.replay, args.batches]):
        data = seed()
        output = Path(mkdtemp(prefix="gallery_delta-", dir=PREVIEW)) / "baseline.json"
        write_new(output, data)
        print(output)
        return
    if not args.baseline or (args.replay and (args.snapshot or args.batches)) or (
        not args.replay and not (args.snapshot and args.batches)
    ) or args.seed:
        parser.error("请单独建立基线，或提供基线和当日快照、图集目录；回放不能混用当日输入。")
    start = perf_counter()
    old = json.loads(args.baseline.read_bytes())
    if args.replay:
        rows = old["products"]
        directories = [*sorted(PREVIEW.glob("gallery_check_20261212-*")), *(PREVIEW / d for d in PILOTS)]
    else:
        raw = args.snapshot.read_bytes()
        snapshot, products = parse_snapshot(raw)
        rows = {key: identity(p) for key, p in products.items() if visible(p)}
        if snapshot["date"] < old["date"] or len(rows.keys() & old["products"].keys()) * 5 < len(old["products"]) * 4:
            raise ValueError("快照早于基线或覆盖不足，停止比对。")
        directories = [d.absolute() for d in args.batches]
    cache = cached_files(old)
    if args.plan:
        slots = download_plan(rows, directories, cache)
        print("需下载", len(slots))
        if slots:
            output = Path(mkdtemp(prefix="gallery_delta-", dir=PREVIEW)) / "downloads.json"
            write_new(output, slots)
            print(output)
        return
    files = {}
    observed = scan(rows, directories, replay=args.replay, cache=cache, files=files)
    scanned = perf_counter()
    counts, tasks = changes(old, rows, observed)
    elapsed = perf_counter() - scanned
    print(dict(counts), "images", sum(len(x["images"] or []) for x in observed.values()),
          "read_hash_s", round(scanned - start, 3), "compare_ms", round(elapsed * 1000, 2))
    if args.previous_view:
        current, updates = mirror(old, rows, tasks, files)
        output = Path(mkdtemp(prefix="gallery_delta-", dir=PREVIEW))
        previous = json.loads(args.previous_view.read_bytes())
        write_view(output / "reviewed.json", raw, previous, old, current, updates)
        valid = {h for item in current.values() for h in item["images"]}
        versions = {k: [d.name, n, h] for k, (d, n, h) in cache.items() if h in valid}
        write_new(output / "baseline.json", {"date": snapshot["date"], "products": rows,
                                           "approved": current, "versions": versions})
        if tasks:
            write_new(output / "changes.json", {"counts": counts, "rows": tasks})
        print(output)
    elif tasks:
        output = Path(mkdtemp(prefix="gallery_delta-", dir=PREVIEW)) / "changes.json"
        write_new(output, {"counts": counts, "rows": tasks})
        print(output)
    if args.replay and (tasks or counts["未变"] != 785):
        raise SystemExit("本机回放与审批不一致。")


if __name__ == "__main__":
    main()
