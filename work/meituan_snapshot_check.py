"""Owner-only content comparison. Never a receipt or permission to publish."""
from collections import Counter
import json

from check_night import shared_input, unique_fields
from gallery_delta import PREVIEW, local_file
from import_catalog import integer, positive_money
from sync_catalog import pinned, verified_parents


def compare_values(specs, items):
    if specs.keys() != items.keys() or not specs:
        raise ValueError("规格集合不同")
    differences, unknown = Counter(), Counter()
    affected = 0
    for sku, spec in specs.items():
        live = items[sku][1]
        checks = (
            ("stock", spec.stock_count, integer(live.get("stock"))),
            ("minimum", integer(spec.minimum) or None, integer(live.get("minimum")) or None),
            ("price", positive_money(spec.base),
             positive_money(live.get("price")) if live.get("unit") == "份" else None),
            # In the observed list -1 corresponds to 无. Missing/zero is not that sentinel.
            ("discount", 0 if spec.discount == "无" else positive_money(spec.discount),
             0 if live.get("discount") == -1 else positive_money(live.get("discount"))),
        )
        affected_row = False
        for field, exported, current in checks:
            if exported is None or current is None:
                unknown[field] += 1
            elif exported != current:
                differences[field] += 1
            else:
                continue
            affected_row = True
        affected += affected_row
    return dict(affected=affected, differences=dict(differences), unknown=dict(unknown))


def compare_snapshot(day, original, night, block, items, total):
    """Bind the independent live scan to the same night, ready marker and saved candidate."""
    audit, _, active = night
    try:
        run = json.loads(original.decode("utf-8-sig"), object_pairs_hook=unique_fields)
        recorded = run["inventory_sync"]["catalog_evidence"]
        digest = recorded["sha256"]
        marker, _, _ = shared_input(day, digest)
        if (marker != recorded or marker["page_products"] != total or marker["dialog_products"] != total
                or run["date"] != day or run["inventory_sync"]["exported_rows"] != len(items)):
            return {"status": "binding"}
        folder = PREVIEW / f"shared_night_{day}_{digest}"
        result = local_file(folder, "result.json")
        if result.stat().st_size > 8192 or (folder / "running.pending").exists():
            return {"status": "binding"}
        raw = result.read_bytes()
        summary = json.loads(raw, object_pairs_hook=unique_fields)
        if (summary["day"] != day or summary["sha256"] != digest or summary["published"] is not False
                or summary["status"] not in ("checked", "review") or summary["historyMatched"] is not True
                or summary["specs"] != len(items) or summary["products"] != total):
            return {"status": "binding"}
        view = json.loads(pinned(local_file(folder, "candidate.json"), summary["candidateHash"]),
                          object_pairs_hook=unique_fields)
        if (view["snapshot"]["date"] != day or "chain" in view or result.read_bytes() != raw
                or shared_input(day, digest)[0] != marker):
            return {"status": "binding"}
        parents = verified_parents(audit, block)
        stored = verified_parents(audit, view)
        moved = sum(stored[k] != parents[k] for k in parents)
        if moved or len(set(parents.values())) != total:
            return {"status": "parents", "moved": moved}
        # Night exports may omit categories. Compare against the saved candidate, not yesterday.
        rows = view["sourceRows"]
        if len(rows) != len(active) or {r["skuId"] for r in rows} != active.keys():
            return {"status": "binding"}
        for row in rows:
            sku = row["skuId"]
            if any(row[k] != v for k, v in active[sku].items() if k != "paths"):
                return {"status": "binding"}
        categories = sum(set(r["paths"]) != set(block["paths"][r["skuId"]]) for r in rows)
        return dict(status="compared", products=total, specs=len(items), categories=categories,
                    **compare_values(audit.specs, items))
    except (OSError, KeyError, TypeError, ValueError):
        return {"status": "binding"}
