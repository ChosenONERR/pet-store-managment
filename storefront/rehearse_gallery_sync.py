"""Carry previously approved images onto a locally preflighted successor, for offline rehearsal only."""

from argparse import ArgumentParser
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
from tempfile import mkdtemp

from catalog_gallery import PREVIEW
from photo_review import IDENTITY, review_rows
from rehearse_catalog_sync import parse_snapshot


MATCH_FIELDS = (*IDENTITY, "minimum", "groupId")


def fingerprint(raw):
    return sha256(raw).hexdigest()


def eligible(row):
    return row is not None and not row.get("singleAlternativeId")


def same_variant(old, new):
    return eligible(new) and all(old.get(key) == new.get(key) for key in MATCH_FIELDS)


def json_file(path):
    return json.loads(path.read_text(encoding="utf-8"))


def load_approved(old_raw, old, old_rows, batches):
    old_hash = fingerprint(old_raw)
    approvals = {}
    for batch in batches:
        reviewed = json_file(batch / "storefront_snapshot_review_pilot.json")
        pinned = json_file(batch / "photo_review_input.json")
        manifest = json_file(batch / "gallery_manifest.json")
        if reviewed.get("photoReviewSource") != old_hash or reviewed["date"] != old["date"] or pinned["date"] != old["date"]:
            raise ValueError("审批批次与指定的无图基础快照不一致。")
        entries = {row["id"]: row for row in manifest["products"]}
        tokens = {row["id"]: row["token"] for row in pinned["rows"]}
        if manifest.get("version") != 2 or len(entries) != len(manifest["products"]) or len(tokens) != len(pinned["rows"]):
            raise ValueError("旧批图集清单或审图输入含重复规格或版本无效。")
        seen = set()
        for item in reviewed["products"]:
            sku = item["id"]
            if sku in seen or sku not in old_rows or not all(item.get(key) == old_rows[sku].get(key) for key in MATCH_FIELDS):
                raise ValueError("原审批快照里的商品身份已经变化。")
            seen.add(sku)
            if "photo" not in item and "gallery" not in item:
                continue
            if sku in approvals:
                raise ValueError("同一规格出现在多份已批准图集中，停止演练。")
            approvals[sku] = load_one(item, old, entries.get(sku), tokens.get(sku), batch)
        if seen != old_rows.keys():
            raise ValueError("原审批快照规格覆盖与基础快照不一致。")
    return approvals


def load_one(approved, old, entry, token, batch):
    if not entry or not token:
        return None
    try:
        [candidate] = review_rows(old, {"version": 2, "products": [entry]}, batch)
    except (OSError, ValueError):
        return None
    if not candidate["gallery"] or (candidate["token"], candidate["thumbnail"], candidate["gallery"]) != (
        token, approved.get("photo"), approved.get("gallery")
    ):
        return None
    return {"source": entry.get("source", entry)["id"], "photo": candidate["thumbnail"], "gallery": candidate["gallery"]}


def carry_approved(old_rows, new_rows, approvals):
    images, outcomes = {}, {}
    for sku, evidence in approvals.items():
        current = new_rows.get(sku)
        if not eligible(current):
            outcomes[sku] = "not-in-candidate"
        elif not same_variant(old_rows[sku], current):
            outcomes[sku] = "target-changed"
        elif evidence is None:
            outcomes[sku] = "gallery-evidence-changed"
        else:
            source = evidence["source"]
            if source not in old_rows or not same_variant(old_rows[source], new_rows.get(source)):
                outcomes[sku] = "shared-source-changed"
            else:
                images[sku] = {key: evidence[key] for key in ("photo", "gallery")}
                outcomes[sku] = "carried"
    return images, outcomes


def rehearse_gallery_sync(old_raw, new_raw, batches):
    old, old_rows = parse_snapshot(old_raw)
    new, new_rows = parse_snapshot(new_raw)
    if new["date"] <= old["date"]:
        raise ValueError("图集承接只接受日期更晚的快照。")
    if 5 * len(old_rows.keys() & new_rows.keys()) < 4 * len(old_rows) or 5 * new["stats"]["source_rows"] < 4 * old["stats"]["source_rows"]:
        raise ValueError("候选快照覆盖率不足，停止演练。")
    if any("photo" in p or "gallery" in p for p in (*old_rows.values(), *new_rows.values())):
        raise ValueError("新旧基础快照必须不含图片。")
    approvals = load_approved(old_raw, old, old_rows, batches)
    images, outcomes = carry_approved(old_rows, new_rows, approvals)
    result = json.loads(new_raw)
    result["products"] = [{**p, **images.get(p["id"], {})} for p in result["products"]]
    result["photoReviewSource"] = fingerprint(new_raw)
    report = {"from": old["date"], "to": new["date"], "statuses": dict(Counter(outcomes.values())), "rows": [
        {"code": old_rows[sku]["code"], "name": old_rows[sku]["name"], "spec": old_rows[sku]["spec"], "result": status}
        for sku, status in outcomes.items() if status != "carried"
    ]}
    return result, report


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("old_base", type=Path)
    parser.add_argument("new_base", type=Path)
    parser.add_argument("approved_batches", type=Path, nargs="+")
    args = parser.parse_args()
    directory = PREVIEW.resolve(strict=True)
    batches = [path.resolve(strict=True) for path in args.approved_batches]
    if any(path.parent != directory or not path.is_dir() for path in batches):
        parser.error("审批批次必须是本地预览目录的独立子目录。")
    result, report = rehearse_gallery_sync(args.old_base.read_bytes(), args.new_base.read_bytes(), batches)
    out = Path(mkdtemp(prefix="gallery_sync_rehearsal-", dir=directory))
    for name, data in (("storefront_snapshot_review_pilot.json", result), ("gallery_sync_report.json", report)):
        (out / name).write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
    print(json.dumps({"directory": str(out), **report["statuses"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
