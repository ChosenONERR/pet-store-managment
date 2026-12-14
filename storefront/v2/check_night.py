"""Compare a healthy night export to the v2 reference. Never issue a receipt."""
from argparse import ArgumentParser
import json
import re
from pathlib import Path

from sync_catalog import pinned, read_batch, reference_batch
from verify_catalog_delivery import batch_day, export_fingerprint, unique_fields


ROOT = Path(__file__).resolve().parents[2]
HISTORY = ROOT / "agent/state/last_healthy_night.json"
INVENTORY = Path("D:/market-research/宠速星/商品库存情况")


def inventory_file(run, day):
    batch_day(day)
    inv = run.get("inventory_sync")
    if (run.get("date") != day or run.get("mode") != "night" or run.get("ok") is not True
            or any(run.get(k) is not False for k in (
                "dry_run", "sync_skipped", "inventory_skipped", "degraded", "recovery_required"))
            or not isinstance(inv, dict) or inv.get("snapshot_date") != day
            or inv.get("source") != "new_export" or inv.get("degraded") is not False
            or inv.get("formula_verification") != "success" or inv.get("duplicate_sku_ids") != 0
            or type(inv.get("exported_rows")) is not int or inv["exported_rows"] < 1):
        raise ValueError("不是指定日期的健康新导出")
    expected = INVENTORY / f"{day} 美团导出商品库存情况.xlsx"
    if Path(inv.get("inventory_file", "")) != expected:
        raise ValueError("日结路径不匹配")
    return expected, inv["exported_rows"]


def compare(reference, night, expected_rows):
    base, _, old = reference
    batch, _, new = night
    if batch.source_rows != expected_rows or len(batch.specs) != expected_rows:
        raise ValueError("规格行数与日结记录不符")
    common = old.keys() & new.keys()
    fields = ("name", "spec", "code", "quantity", "originalPrice", "shopDiscount", "monthlySales",
              "minimum", "tierDiscount", "noPromotion")
    return {
        "businessDay": batch.day.isoformat(), "referenceDay": base.day.isoformat(),
        "specs": batch.source_rows, "selling": len(new),
        "onlyInReference": len(base.specs.keys() - batch.specs.keys()),
        "onlyInNight": len(batch.specs.keys() - base.specs.keys()),
        "sellingSetDifference": len(old.keys() ^ new.keys()),
        "different": {k: sum(new[i][k] != old[i][k] for i in common) for k in fields},
        "hasCategoryColumns": all(row["paths"] is not None for row in new.values()),
        "deliveryVerified": False,
    }


def inspect_download(evidence, day, size, digest, expected_task=None):
    if evidence is None:
        return {"recorded": False, "submissionMatched": False, "scopeConfirmed": False}
    if (not isinstance(evidence, dict) or evidence.get("version") != 1
            or evidence.get("batch_date") != day or evidence.get("size_bytes") != size
            or evidence.get("sha256") != digest):
        raise ValueError("日结记录与当前导出文件不一致")
    task = evidence.get("task_fingerprint")
    valid = bool(isinstance(task, str) and re.fullmatch(r"[a-f0-9]{64}", task))
    if expected_task is not None and valid and task != expected_task:
        raise ValueError("下载历史与日结任务不一致")
    matched = (valid and evidence.get("same_store") is True and evidence.get("single_new") is True
               and task == evidence.get("submission_fingerprint"))
    count = evidence.get("page_products")
    counts_agree = (type(count) is int and count > 0 and type(evidence.get("dialog_products")) is int
                    and count == evidence["dialog_products"])
    return {"recorded": True, "historyMatched": valid and task == expected_task,
            "submissionMatched": matched, "pageCountsAgree": counts_agree,
            "scopeConfirmed": matched and counts_agree and evidence.get("scope") == "all_products"}


def shared_input(day, digest):
    """Check the private handoff, not the ledger or a delivery receipt."""
    batch_day(day)
    marker = HISTORY.parent / f"night_export_{day}.ready.json"
    path = INVENTORY / f"{day} 美团导出商品库存情况.xlsx"
    if (not re.fullmatch(r"[a-f0-9]{64}", digest) or marker.is_symlink()
            or not 0 < marker.stat().st_size <= 8192 or path.resolve(strict=True) != path
            or not 0 < path.stat().st_size <= 16 * 1024 * 1024):
        raise ValueError("原表或交接路径异常")
    evidence = json.loads(marker.read_text(encoding="utf-8-sig"), object_pairs_hook=unique_fields)
    download = inspect_download(evidence, day, path.stat().st_size, digest)
    if (not download["recorded"] or evidence.get("same_store") is not True
            or evidence.get("single_new") is not True
            or not re.fullmatch(r"[a-f0-9]{64}", evidence.get("task_fingerprint") or "")
            or evidence.get("submission_fingerprint") not in (None, evidence["task_fingerprint"])):
        raise ValueError("不能确认唯一的本店下载任务")
    return evidence, download, pinned(path, digest)


def load_shared(day, digest, identities):
    evidence, download, raw = shared_input(day, digest)
    groups, reference = reference_batch()
    night = read_batch(raw, day, groups, identities=identities)
    return reference, night, dict(compare(reference, night, len(identities)), download=download), evidence


def load_night(day, *, identities=None, expected_task=None):
    state = HISTORY.read_bytes()
    run = json.loads(state.decode("utf-8-sig"), object_pairs_hook=unique_fields)
    path, count = inventory_file(run, day)
    size = path.stat().st_size
    if not 0 < size <= 16 * 1024 * 1024 or path.resolve(strict=True) != path:
        raise ValueError("文件异常")
    digest = export_fingerprint(path, size)
    observation = inspect_download(run["inventory_sync"].get("catalog_evidence"), day, size, digest, expected_task)
    groups, reference = reference_batch()
    night = read_batch(pinned(path, digest), day, groups, identities=identities)
    if HISTORY.read_bytes() != state or export_fingerprint(path, size) != digest:
        raise ValueError("检查期间日结记录或原表有变化")
    return reference, night, dict(compare(reference, night, count), download=observation)


def check(day):
    return load_night(day)[2]


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--business-day", required=True)
    args = parser.parse_args()
    try:
        print(json.dumps(check(args.business_day)))
    except Exception:
        parser.exit(1, "日结日期、来源或商品原表校验未通过。请核对健康日结记录和原表。\n")
