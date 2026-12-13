"""Prepare a local gallery batch from chosen SKU IDs and existing evidence."""
from argparse import ArgumentParser
from collections import Counter, defaultdict
from datetime import date
import json
from pathlib import Path

from catalog_gallery import PREVIEW
from photo_review import IDENTITY, review_rows


def prepare_batch(snapshot, selection, seed, prior, directory, *, refresh=False):
    ids = selection["ids"]
    deferred = set(selection.get("deferred", []))
    if (not isinstance(ids, list) or not 1 <= len(ids) <= 40
            or any(not isinstance(sku, str) for sku in ids) or len(ids) != len(set(ids))
            or not deferred.issubset(ids)):
        raise ValueError("批次须提供 1–40 个不重复的规格 ID，暂缓项必须属于本批。")
    by_id = {p["id"]: p for p in snapshot["products"]}
    seeds = {p["id"]: p for p in seed["products"]}
    if (len(by_id) != len(snapshot["products"]) or len(seeds) != len(seed["products"])
            or (refresh and not set(ids).issubset(seeds))):
        raise ValueError("快照或候选清单身份重复，或刷新时缺旧批身份。")
    history = {p["id"]: p for p in prior["results"]}
    by_code = defaultdict(set)
    by_title = Counter()
    for p in snapshot["products"]:
        if not p.get("singleAlternativeId"):
            if p.get("code"):
                by_code[p["code"]].add(p["name"])
            by_title[p["name"]] += 1

    entries, lines, eligible_lines = [], [], []
    for sku in ids:
        p = by_id.get(sku)
        seed_entry = seeds.get(sku)
        if not p or not p.get("shelf") or p.get("singleAlternativeId"):
            if refresh:
                old = {**seed_entry, "shelf": None}
                lines.append({"product": old, "status": "本批不送审", "saved_count": 0,
                              "historic_count": 0, "notes": "新快照未收录、已隐藏或无有效货架；不借用旧图。"})
                continue
            raise ValueError(f"规格 {sku} 已下架、隐藏或缺可用货架，不生成本批。")
        earlier = history.get(sku, {})
        historic_images = earlier.get("images") or []
        checked = (earlier.get("event") == "ok" and all(earlier.get(k) == p[k] for k in IDENTITY)
                   and sum(im.get("primary") is True for im in historic_images) == 1)
        changed = []
        if refresh:
            for key, label in (("code", "货号"), ("name", "商品名称"), ("spec", "规格")):
                if seed_entry.get(key) != p[key]:
                    changed.append(f"货号 KW{seed_entry.get(key, '未知')} → KW{p[key]}" if key == "code" else f"{label}变更")
            if "source" in seed_entry:
                evidence = seed_entry["source"]
                if not isinstance(evidence, dict) or not isinstance(evidence.get("id"), str):
                    raise ValueError("共用图清单缺少有效来源规格。")
                source = by_id.get(evidence["id"])
                if not source or source.get("singleAlternativeId") or any(source[k] != evidence.get(k) for k in IDENTITY):
                    changed.append("共用图的来源规格无法沿用")
            if changed:
                seed_entry = None
        if sku in deferred and seed_entry and seed_entry.get("images"):
            raise ValueError(f"暂缓项 {sku} 有候选图，请明确是否纳入本批审核。")
        risks = []
        if len(by_code[p["code"]]) > 1:
            risks.append("重码不同商品")
        if by_title[p["name"]] > 1:
            risks.append("核对规格与包装")
        if p["inStock"] is not True:
            risks.append("缺货或库存未知，保留作串图对照")
        notes = "、".join(risks) or "按商品及规格核对"
        status = ("本轮暂缓" if sku in deferred else "已备图待审核" if seed_entry and seed_entry.get("images")
                  else "已见预览，待保存" if checked else "待核对图源")
        if changed:
            notes = "、".join(changed) + "，不继承旧图或旧预览，重新核对。"
            if sku not in deferred:
                status = "资料变更待复核"
        entry = seed_entry if seed_entry else {**{k: p[k] for k in IDENTITY}, "images": None, "reason": notes.rstrip("。") + "。"}
        entries.append(entry)
        lines.append({"product": p, "status": status, "historic_count": len(historic_images) if checked and not changed else 0,
                      "notes": notes, "saved_count": 0})
        eligible_lines.append(lines[-1])

    manifest = {"version": 2, "products": entries}
    if entries:
        for line, verified in zip(eligible_lines, review_rows(snapshot, manifest, directory), strict=True):
            line["saved_count"] = len(verified["gallery"])
    return manifest, lines


def batch_report(date, lines):
    status_counts = Counter(line["status"] for line in lines)
    stock_counts = Counter(line["product"]["shelf"] for line in lines if line["status"] != "本批不送审")
    escape = lambda v: str(v or "—").replace("|", "&#124;").replace("\n", " ")
    headers = ["货号", "商品", "规格", "货架", "规格 ID", "状态", "需留意"]
    output = ["# 首批商品图集清单", "",
              f"库存快照：{date}。共 {len(lines)} 个规格。" +
              ("现行货架：" + "、".join(f"{shelf} 号架（{n} 项）" for shelf, n in sorted(stock_counts.items())) + "。" if stock_counts else ""),
              "", " · ".join(f"{status} {n} 项" for status, n in status_counts.items()) + "。",
              "",
              "这不是审核通过名单。只把已经保存、能匹配到当前规格的图片送审；历史预览数不等于已保存。缺图或暂缓项保留占位。"
              "本批以常见找货品类及错误配图风险取样，未按销量排序。", "",
              "| " + " | ".join(headers) + " |", "| " + " | ".join(["---"] * len(headers)) + " |"]
    for line in lines:
        p = line["product"]
        status = line["status"]
        if line["saved_count"]:
            status += f"（{line['saved_count']} 张）"
        elif line["historic_count"]:
            status += f"（曾见 {line['historic_count']} 张）"
        cells = [f"KW{p['code']}", p["name"], p["spec"], p["shelf"], p["id"], status, line["notes"]]
        output.append("| " + " | ".join(map(escape, cells)) + " |")
    return "\n".join(output) + "\n"


def main():
    parser = ArgumentParser(description=__doc__)
    for key in ("selection", "seed", "prior"):
        parser.add_argument(key, type=Path)
    parser.add_argument("--refresh-from", type=Path, metavar="SNAPSHOT", help="用指定新快照复核旧批，输出按日期另存")
    args = parser.parse_args()
    directory = args.seed.resolve(strict=True).parent
    if not directory.is_relative_to(PREVIEW.resolve()):
        parser.error("请把本地候选清单及图片放在找货预览输出目录内。")
    def read(path):
        return json.loads(path.read_text(encoding="utf-8"))

    snapshot = read(args.refresh_from or PREVIEW / "storefront_snapshot_variant_pilot.json")
    day = date.fromisoformat(snapshot["date"]).isoformat()
    suffix = f"_{day}" if args.refresh_from else ""
    manifest_path = directory / f"gallery_batch_manifest{suffix}.json"
    report_path = directory / f"首批商品图集清单{suffix}.md"
    if manifest_path.exists() or report_path.exists():
        parser.error("此目录已有批次产物，为保留后续补录，不覆盖原清单。")
    manifest, lines = prepare_batch(snapshot, read(args.selection), read(args.seed), read(args.prior), directory,
                                    refresh=args.refresh_from is not None)
    with manifest_path.open("x", encoding="utf-8") as file:
        json.dump(manifest, file, ensure_ascii=False, separators=(",", ":"))
    with report_path.open("x", encoding="utf-8") as file:
        file.write(batch_report(day, lines))
    print(json.dumps(Counter(line["status"] for line in lines), ensure_ascii=False))


if __name__ == "__main__":
    main()
