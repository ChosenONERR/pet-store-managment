"""Small, private image deltas for the shared workbook. Never a delivery receipt."""
from datetime import timedelta
from hashlib import sha256
import json
from time import monotonic

from check_night import HISTORY, batch_day, unique_fields
from gallery_delta import PREVIEW, identity, visible, local_file
from read_meituan_gallery import cache_batch
from meituan_gallery_cache import public_get
from sync_catalog import pinned
from sync_gallery import HASH, gallery_updates
from read_source import read_source


def fingerprint(value):
    return sha256(json.dumps(value, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def owner(row, parents, identities):
    sku = row["id"]
    return fingerprint([identity(row), parents[sku], identities[sku][2]])


def order(links):
    return fingerprint([url.replace("http://", "https://", 1) for url in links])


def seed():
    # Rehearsal assets only. Never read rehearsal prices/quantities into the new catalog.
    folder = PREVIEW / "catalog_candidate_20261213_1639"
    base = json.loads(pinned(folder / "candidate.json",
        "a7fa1658fa2c95edba480eb85b0b36ff544130805a6c199d2c92d125f79513d1"))
    sources = json.loads(pinned(folder / "gallery_sources.json",
        "181476759874941a883123198149b38449b39a2289903714715ecd0587430b5e"))
    delta = json.loads(pinned(folder / "updates.json",
        "6d799fd0cfa0e885f5933c8e5a940245ffb693a6f6a226d76fbf8d7863708302"))
    if base["manualSHA"] != sources["manualSHA"] or base["manualSHA"] != delta["manualSHA"]:
        raise ValueError("图集缓存批次不一致")
    identities = {}
    read_source(pinned(folder / "products.xlsx", base["manualSHA"]), identities=identities)
    cache = {}
    for row in base["snapshot"]["products"]:
        sku = row["id"]
        if visible(row) and sources["links"].get(sku) and (sku in base["reuse"] or sku in delta["updates"]):
            cache[sku] = [owner(row, base["skuParents"], identities), order(sources["links"][sku]),
                          base["snapshot"]["date"], delta["updates"].get(sku, "base")]
    return cache, base["skuParents"]


def previous_cache(day):
    # Follow only the preceding day's fixed marker. Failed, missing or changed
    # candidates cannot establish new source identities or new prices.
    prior = (batch_day(day) - timedelta(days=1)).isoformat()
    marker = HISTORY.parent / f"night_export_{prior}.ready.json"
    if not marker.exists():
        return seed()
    if marker.is_symlink() or marker.stat().st_size > 8192:
        raise ValueError("前一日交接记录异常")
    evidence = json.loads(marker.read_bytes(), object_pairs_hook=unique_fields)
    digest = evidence["sha256"]
    if evidence["batch_date"] != prior or not HASH.fullmatch(digest):
        raise ValueError("前一日批次不匹配")
    folder = PREVIEW / f"shared_night_{prior}_{digest}"
    if not (folder / "result.json").exists():
        return seed()
    result = json.loads(local_file(folder, "result.json").read_bytes(), object_pairs_hook=unique_fields)
    if result["day"] != prior or result["sha256"] != digest:
        raise ValueError("前一日图片来源不匹配")
    if result["status"] not in ("checked", "review") or result.get("historyMatched") is not True:
        return seed()
    raw = pinned(local_file(folder, "candidate.json"), result["candidateHash"])
    prior_view = json.loads(raw, object_pairs_hook=unique_fields)
    if prior_view["snapshot"]["date"] != prior or "chain" in prior_view:
        raise ValueError("前一日候选异常")
    if "galleryCache" not in prior_view:
        return seed()
    return prior_view["galleryCache"], prior_view["skuParents"]


def sync_photos(snapshot, binding, parents, identities, links, previous, *, online, get=public_get):
    day = binding[0]
    if snapshot["date"] != day or not HASH.fullmatch(binding[1]):
        raise ValueError("图集与原表日期或指纹不匹配")
    rows = {p["id"]: p for p in snapshot["products"] if visible(p)}
    keep, wanted, rotate, changed = {}, {}, [], []
    stats = dict(changed=0, refreshed=0, retry=0, removed=0, requests=0, bodyBytes=0, notModified=0)
    for sku, row in rows.items():
        key = owner(row, parents, identities)
        old = previous.get(sku)
        if old and old[0] == key:
            keep[sku] = old
        current = links.get(sku)
        if current is None:  # missing/unreadable is never an explicit deletion
            stats["retry"] += 1
            continue
        wanted[sku] = [key, order(current), day]
        if current == []:
            keep[sku] = [*wanted[sku], None]
            stats["removed"] += 1
        elif sku not in keep or keep[sku][1] != wanted[sku][1]:
            changed.append(sku)
        elif keep[sku][2] < day:
            rotate.append((keep[sku][2], sku))

    # Cap the browser-independent download work. Do not hold the whole shop in RAM.
    stats["changed"] = len(changed)
    queue = changed + [sku for _, sku in sorted(rotate)[:5]]
    selected = queue[:40] if online else []
    stats["retry"] += max(0, len(changed) - len(selected))
    deadline = monotonic() + 180

    def bounded(url, since):
        if monotonic() >= deadline or stats["requests"] >= 160 or stats["bodyBytes"] >= 64 * 1024 * 1024:
            raise OSError("本轮图集额度已用完")
        stats["requests"] += 1
        response = get(url, since)
        stats["bodyBytes"] += len(response[3])
        return response

    # A prior private index allows conditional reads. A failed group does not
    # advance its source fingerprint: it remains eligible on the following day.
    batches = {}
    for sku in selected:
        prior = keep.get(sku, [None])[-1]
        name = prior["batch"] if isinstance(prior, dict) else None
        batches.setdefault(name, {})[sku] = dict(rows[sku], _binding=binding)
    for name, group in batches.items():
        try:
            result = cache_batch(group, links, previous=name, get=bounded)
            fresh, _ = gallery_updates(snapshot, binding, [result["batch"]])
            stats["notModified"] += result["notModified"]
            if not fresh.keys() <= group.keys():
                raise ValueError("图集范围不符")
        except (OSError, KeyError, ValueError):
            fresh = {}
        for sku in group:
            if sku not in fresh:
                stats["retry"] += 1
                continue
            keep[sku] = [*wanted[sku], fresh[sku]]
            stats["refreshed"] += 1
    return keep, stats
