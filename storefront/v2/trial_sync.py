"""Private pipe for local candidates. Shared runs may cache display images only."""
import json
import os
import stat
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "work"))
from read_meituan_gallery import collect, merchant, compare_list, clean, match
from shared_gallery import previous_cache, sync_photos
from check_meituan_export import check as history_check
from meituan_snapshot_check import compare_values
from check_night import load_night, load_shared, shared_input, HISTORY
from sync_catalog import apply_categories, carry, photo_reference, verified_parents


def trial(day, shared_digest=None):
    identities, tree, block = {}, [], {}
    if shared_digest is None:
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
        else:
            matched = history_check(day, shared=evidence)["historyMatched"]
    except Exception:
        matched = False
    with merchant() as evaluate:
        items, total, pages = collect(evaluate, categories=tree, preview_ids=rows,
                                      check_offers=shared_digest is not None)
    result = compare_list(identities, rows, reference[2], items, tree, categories=block)
    if shared_digest is not None:
        if shared_input(day, shared_digest)[0] != evidence:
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
        links = {sku: match(dict(row, id=sku, _sourceCode=identities[sku][2]), *items[sku])
                 for sku, row in rows.items()}
        prior, prior_parents = previous_cache(day)
        report["membershipIssues"] = sum(parents.get(sku) != parent for sku, parent in prior_parents.items())
        cache, stats = sync_photos(snapshot, [day, shared_digest], parents, identities, links,
                                   prior, online=matched)
        if shared_input(day, shared_digest)[0] != evidence:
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
    if not stat.S_ISFIFO(os.fstat(sys.stdout.fileno()).st_mode) or not (len(sys.argv) == 2 or shared):
        sys.exit("请使用本机 trial_sync.mjs。")
    try:
        sys.stdout.buffer.write(json.dumps(trial(sys.argv[1], sys.argv[3] if shared else None), allow_nan=False,
                                           ensure_ascii=False, separators=(",", ":")).encode())
    except Exception as error:
        import traceback
        frame = traceback.extract_tb(error.__traceback__)[-1]
        sys.exit(f"试算停止：{type(error).__name__} ({frame.name}:{frame.lineno})")
