"""Private pipe for local candidates. Shared runs may cache display images only."""
import json
import os
import stat
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "work"))
from read_meituan_gallery import collect, merchant, compare_list, clean, match
from shared_gallery import previous_cache, sync_photos, seed
from check_meituan_export import check as history_check, history_rows, remote_bytes, shared_match
from check_night import compare, inspect_download, read_batch, reference_batch
from hashlib import sha256
from meituan_snapshot_check import compare_values
from check_night import load_night, load_shared, shared_input, HISTORY
from sync_catalog import apply_categories, carry, photo_reference, verified_parents


def owner_input(day, request, identities):
    evidence = request["catalogEvidence"]
    target = day.replace("-", ".")
    if not evidence["task_time"].startswith(target + " ") or evidence["scope"] not in ("all_products", "unknown"):
        raise ValueError("本次任务日期或范围不符")
    rows = history_rows(target)
    if not shared_match(rows, target, evidence) or not shared_match(
            [r for r in rows if r["href"] == request["downloadUrl"]], target, evidence):
        raise ValueError("任务历史与下载不一致")
    raw = remote_bytes(request["downloadUrl"])
    digest = sha256(raw).hexdigest()
    download = inspect_download(dict(evidence, batch_date=day, sha256=digest, size_bytes=len(raw)),
                                day, len(raw), digest)
    if not download["submissionMatched"]:
        raise ValueError("缺少独立提交回执")
    groups, reference = reference_batch()
    batch = read_batch(raw, day, groups, identities=identities)
    status = dict(compare(reference, batch, len(identities)), download=download)
    return reference, batch, status, evidence, digest


def trial(day, shared_digest=None, *, owner=None):
    identities, tree, block = {}, [], {}
    if owner is not None:
        reference, night, status, evidence, shared_digest = owner_input(day, owner, identities)
    elif shared_digest is None:
        original = HISTORY.read_bytes()
        reference, night, status = load_night(day, identities=identities)
    else:
        reference, night, status, evidence = load_shared(day, shared_digest, identities)
    audit, snapshot, rows = night
    try:
        if shared_digest is None:
            history = history_check(day)
            matched = bool(history.get("healthyNight") and history.get("uniqueTime")
                           and history.get("download", {}).get("historyMatched"))
        elif owner is not None:
            matched = True  # owner_input verified both task and download before reading the sheet
        else:
            matched = history_check(day, shared=evidence)["historyMatched"]
    except Exception:
        matched = False
    with merchant() as evaluate:
        items, total, pages = collect(evaluate, categories=tree, preview_ids=rows,
                                      check_offers=shared_digest is not None)
    result = compare_list(identities, rows, reference[2], items, tree, categories=block)
    if shared_digest is not None:
        if owner is None and shared_input(day, shared_digest)[0] != evidence:
            raise ValueError("核对期间交接记录有变化")
        if any(evidence.get(key) not in (None, total) for key in ("page_products", "dialog_products")):
            raise ValueError("本店列表与导出商品数不一致")
    elif HISTORY.read_bytes() != original:
        raise ValueError("日结已变化")
    report = dict(day=day, pages=pages, products=total, specs=len(items), comparison=result,
                  changes=status["different"], historyMatched=matched,
                  submissionMatched=status["download"]["submissionMatched"],
                  scopeConfirmed=status["download"]["scopeConfirmed"])
    if not result["complete"]:
        return dict(report=report)
    flags = dict(retainedPaths=0, pendingPaths=0 if status["hasCategoryColumns"] else len(rows))
    catalog_tree = apply_categories(rows, block, flags)
    parents = verified_parents(audit, block)
    preview = dict(snapshot=snapshot, sourceRows=list(rows.values()), tree=catalog_tree,
                   skuParents=parents, reports=[])
    if shared_digest is not None:
        report["offers"] = compare_values(audit.specs, items)
        if owner is not None:
            report["coverageVerified"] = (total > 0 and len(set(parents.values())) == total
                                          and items.keys() == audit.specs.keys() == identities.keys()
                                          and report["offers"]["affected"] == 0)
            if not report["coverageVerified"]:
                return dict(report=report)
        links = {sku: match(dict(row, id=sku, _sourceCode=identities[sku][2]), *items[sku])
                 for sku, row in rows.items()}
        if owner is None:
            prior, prior_parents = previous_cache(day)
        elif owner.get("prior"):
            prior, prior_parents = owner["prior"]["galleryCache"], owner["prior"]["skuParents"]
        else:
            prior, prior_parents = seed()
        report["membershipIssues"] = sum(parents.get(sku) != parent for sku, parent in prior_parents.items())
        cache, stats = sync_photos(snapshot, [day, shared_digest], parents, identities, links,
                                   prior, online=matched)
        if owner is None and shared_input(day, shared_digest)[0] != evidence:
            raise ValueError("图片检查期间交接记录变化")
        preview["galleryCache"] = cache
        preview["imageUpdates"] = {sku: entry[3] for sku, entry in cache.items() if entry[3] != "base"}
        preview["reuse"] = [sku for sku, entry in cache.items() if entry[3] == "base"]
        report["galleries"] = stats
    else:
        changed = {k for k in rows.keys() & reference[2].keys()
                   if clean(audit.specs[k].code) != clean(reference[0].specs[k].code)}
        preview["reuse"] = list(carry(photo_reference(reference[1]["products"]), snapshot["products"], changed))
    return dict(report=report, preview=preview)


if __name__ == "__main__":
    shared = len(sys.argv) == 4 and sys.argv[2] == "--shared"
    private = len(sys.argv) == 3 and sys.argv[2] == "--owner"
    if not stat.S_ISFIFO(os.fstat(sys.stdout.fileno()).st_mode) or not (len(sys.argv) == 2 or shared or private):
        sys.exit("请使用本机 trial_sync.mjs。")
    try:
        request = json.loads(sys.stdin.buffer.read()) if private else None
        if private and not isinstance(request, dict):
            raise ValueError("缺少商城请求")
        result = trial(sys.argv[1], sys.argv[3] if shared else None, owner=request)
        sys.stdout.buffer.write(json.dumps(result, allow_nan=False,
                                           ensure_ascii=False, separators=(",", ":")).encode())
    except Exception as error:
        import traceback
        frame = traceback.extract_tb(error.__traceback__)[-1]
        sys.exit(f"试算停止：{type(error).__name__} ({frame.name}:{frame.lineno})")
