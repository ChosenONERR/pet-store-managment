"""Compare two existing v1 JSON snapshots; publish only to disposable rehearsal state."""

import argparse
from collections import Counter
from datetime import date
from decimal import Decimal
import json
import os
from pathlib import Path, PureWindowsPath
from tempfile import NamedTemporaryFile, TemporaryDirectory


REPORT = (Path(__file__).resolve().parents[1] / "outputs" / "customer_storefront_preview"
          / "catalog_sync_rehearsal" / "report.md")
STOCK = {True: "有货", False: "缺货", None: "未知"}
PRICE = {"regular": "普通价", "snapshot": "折扣参考", None: "无法核实"}
GROUP_FIELDS = ("groupId", "minimum", "offer", "singleAlternativeId")
PRICE_RESULTS = ("金额变动", "仅价类切换", "转为无法核实", "恢复可比", "两批均无法核实", "可比且未变")


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def unique_object(pairs):
    result = {}
    for key, value in pairs:
        require(key not in result, f"JSON 对象键重复：{key}")
        result[key] = value
    return result


def reject_constant(value):
    raise ValueError(f"非法 JSON 数值：{value}")


def money(value):
    return type(value) in (int, Decimal) and 0 < value <= Decimal("1.7976931348623157e308")


def parse_snapshot(raw):
    snapshot = json.loads(raw.decode("utf-8"), parse_float=Decimal,
                          parse_constant=reject_constant, object_pairs_hook=unique_object)
    require(isinstance(snapshot, dict) and type(snapshot.get("version")) is int
            and snapshot["version"] == 1, "只接受 v1 快照对象")
    stamp = snapshot.get("date")
    require(isinstance(stamp, str) and date.fromisoformat(stamp).isoformat() == stamp,
            "date 必须是有效的 YYYY-MM-DD")
    products = snapshot.get("products")
    require(isinstance(products, list) and products, "products 必须是非空列表")
    stats = snapshot.get("stats")
    require(isinstance(stats, dict) and all(type(v) is int and v >= 0 for v in stats.values())
            and {"source_rows", "active_specs"} <= stats.keys(), "stats 缺少必要计数或类型无效")

    by_id, counted, groups = {}, Counter(), set()
    for i, row in enumerate(products, 1):
        require(isinstance(row, dict) and {"id", "name", "inStock", "price", "priceKind"} <= row.keys(),
                f"规格行 {i} 缺少必要字段")
        sku = row["id"]
        require(isinstance(sku, str) and sku and sku == sku.strip(), f"规格行 {i} 的 ID 无效")
        require(sku not in by_id, f"SKU ID 重复：{sku}")
        require(isinstance(row["name"], str) and row["name"].strip(), f"SKU {sku} 名称为空或无效")
        stock, price, kind = row["inStock"], row["price"], row["priceKind"]
        require(stock is None or type(stock) is bool, f"SKU {sku} 库存状态类型无效")
        require((price is None and kind is None) or (money(price) and kind in ("regular", "snapshot")),
                f"SKU {sku} 价格或价类无效")
        for field in ("groupId", "singleAlternativeId"):
            value = row.get(field)
            require(value is None or (isinstance(value, str) and value.strip()), f"SKU {sku} 的 {field} 无效")
        code, shelf, minimum = (row.get(k) for k in ("code", "shelf", "minimum"))
        require(code is None or (isinstance(code, str) and len(code) == 4 and code.isdecimal()), f"SKU {sku} 的 code 无效")
        expected_shelf = int(code[0]) if code and code[0] in "123456" else None
        require(shelf == expected_shelf and (shelf is None or type(shelf) is int), f"SKU {sku} 的 code/shelf 不一致")
        require(minimum is None or (type(minimum) is int and minimum > 0), f"SKU {sku} 的 minimum 无效")
        require(minimum in (None, 1) or price is None, f"SKU {sku} 多件起购档不能指定单买价")
        offer = row.get("offer")
        require(offer is None or (isinstance(offer, dict) and money(offer.get("unitPrice"))
                and money(offer.get("minimumTotal")) and isinstance(offer.get("unit"), str)
                and offer.get("kind") in ("regular", "snapshot")), f"SKU {sku} 试跑档位价格无效")
        by_id[sku] = row

        # Mirror v1 importer accounting: visibility is grouped, price/stock stats exclude linked bulk rows.
        if row.get("groupId"):
            groups.add(row["groupId"])
            counted["group_members"] += 1
        if row.get("singleAlternativeId"):
            counted["merged_bulk"] += 1
        else:
            counted[{"regular": "regular_price", "snapshot": "discount_reference", None: "pending_price"}[kind]] += 1
            counted["no_4digit_code"] += not row.get("code")
            counted["sold_out"] += stock is False
            counted["unknown_stock"] += stock is None

    counted["active_specs"] = len(by_id)
    counted["visible"] = len(by_id) - counted["merged_bulk"] - counted.pop("group_members", 0) + len(groups)
    counted["reviewed_groups"] = len(groups)
    if "groupReview" in snapshot or "needs_group_review" in stats:
        require(isinstance(snapshot.get("groupReview"), list), "groupReview 必须是列表")
        hints = {(row["code"], row["name"]) for row in products if row.get("code") and row.get("groupId")}
        expected_ids = {row["id"] for row in products if not row.get("groupId")
                        and (row.get("code"), row["name"]) in hints}
        review_ids = []
        for entry in snapshot["groupReview"]:
            require(isinstance(entry, dict) and isinstance(entry.get("id"), str), "groupReview 条目无效")
            review_ids.append(entry["id"])
        require(len(review_ids) == len(expected_ids) and set(review_ids) == expected_ids, "groupReview 与商品不一致")
        counted["needs_group_review"] = len(expected_ids)
    require(stats["source_rows"] == len(by_id) + stats.get("off_sale", 0) + stats.get("expiry_excluded", 0),
            "source_rows 与在售及排除行计数不一致")
    for key in ("active_specs", "visible", "merged_bulk", "regular_price", "discount_reference", "pending_price",
                "no_4digit_code", "sold_out", "unknown_stock", "reviewed_groups", "needs_group_review"):
        if key in stats:
            require(stats[key] == counted[key], f"stats.{key} 与商品不一致：应为 {counted[key]}")
    return snapshot, by_id


def atomic_write(target, raw):
    """Stage next to the destination; close the handle before Windows replacement."""
    staged = None
    try:
        with NamedTemporaryFile(dir=target.parent, suffix=".partial", delete=False) as stream:
            staged = Path(stream.name)
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(staged, target)
    finally:
        if staged is not None:
            staged.unlink(missing_ok=True)


def accept_batch(candidate, target):
    """Validate the entire byte sequence, then replace only the rehearsal copy."""
    new, new_rows = parse_snapshot(candidate)
    if target.exists():
        old_raw = target.read_bytes()
        if candidate == old_raw:
            return new, new_rows
        old, old_rows = parse_snapshot(old_raw)
        if new == old:
            return new, new_rows
        require(new["date"] > old["date"], "候选日期必须晚于暂存版（同日异内容或回退均拒绝）")
        for label, current, previous in (
            ("来源行数", new["stats"]["source_rows"], old["stats"]["source_rows"]),
            ("旧 SKU 保留数", len(new_rows.keys() & old_rows.keys()), len(old_rows)),
        ):
            require(5 * current >= 4 * previous, f"明显残缺保护：{label} {current}/{previous} 低于 80%")
    atomic_write(target, candidate)
    return new, new_rows


def price_result(before, after):
    a, b = before["price"], after["price"]
    if a is None or b is None:
        return PRICE_RESULTS[4] if a is b else PRICE_RESULTS[2 if b is None else 3]
    if a != b:
        return PRICE_RESULTS[0]
    return PRICE_RESULTS[1 if before["priceKind"] != after["priceKind"] else 5]


def compare(old, new):
    common = sorted(old.keys() & new.keys())
    stock = [sku for sku in common if old[sku]["inStock"] != new[sku]["inStock"]]
    price = {sku: price_result(old[sku], new[sku]) for sku in common}
    location = [sku for sku in common if any(old[sku].get(k) != new[sku].get(k) for k in ("code", "shelf"))]
    group = [sku for sku in common if any(old[sku].get(k) != new[sku].get(k) for k in GROUP_FIELDS)]
    return sorted(new.keys() - old.keys()), sorted(old.keys() - new.keys()), stock, price, location, group


def rejected_without_change(raw, target, expected):
    before = target.read_bytes()
    try:
        accept_batch(raw, target)
    except ValueError as error:
        require(expected in str(error), f"拒绝原因不符：{error}")
        require(target.read_bytes() == before, "失败后暂存版字节发生变化")
        return str(error)
    raise ValueError("坏批次意外通过")


def rehearse(old_raw, new_raw):
    with TemporaryDirectory(prefix="storefront-sync-rehearsal-") as scratch:
        target = Path(scratch) / "accepted.json"
        old, before = accept_batch(old_raw, target)
        new, after = accept_batch(new_raw, target)
        same_day = old["date"] == new["date"]
        accepted = old_raw if same_day else new_raw
        require(target.read_bytes() == accepted, "暂存版与预期输入字节不符")
        timestamp = target.stat().st_mtime_ns
        for replay in (accepted, b"\n" + accepted):
            accept_batch(replay, target)
            require(target.read_bytes() == accepted and target.stat().st_mtime_ns == timestamp,
                    "重送同义批次改动了暂存版")

        # Change one actual stock state; keep the v1 source counters consistent.
        same_day_change = json.loads(new_raw)
        row = same_day_change["products"][0]
        row["inStock"] = row["inStock"] is False
        for key, state in (("sold_out", False), ("unknown_stock", None)):
            if key in same_day_change["stats"]:
                same_day_change["stats"][key] = sum(p["inStock"] is state for p in same_day_change["products"]
                                                     if not p.get("singleAlternativeId"))
        ordinal = date.fromisoformat(new["date"]).toordinal()
        later = date.fromordinal(ordinal + 1).isoformat()
        demo = {"version": 1, "date": later, "products": [
            {"id": sku, "name": row["name"], "inStock": None, "price": None, "priceKind": None}
            for sku, row in after.items()
        ]}
        total = len(demo["products"])
        demo["stats"] = {"source_rows": new["stats"]["source_rows"], "active_specs": total,
                         "off_sale": new["stats"]["source_rows"] - total}
        rollback = old_raw if not same_day else json.dumps(
            {**demo, "date": date.fromordinal(ordinal - 1).isoformat()}).encode()
        demo["products"].append(demo["products"][0])
        duplicates = json.dumps(demo).encode()
        demo["products"] = demo["products"][:total // 2]
        remaining = len(demo["products"])
        demo["stats"].update(active_specs=remaining, off_sale=new["stats"]["source_rows"] - remaining)
        guard = "残缺保护" if remaining else "非空列表"
        failures = [(label, rejected_without_change(raw, target, reason)) for label, raw, reason in (
            ("坏 JSON", b"{", "Expecting"), ("重复 SKU", duplicates, "ID 重复"),
            ("统计自洽但明显残缺", json.dumps(demo).encode(), guard),
            ("同日异内容（实际库存变化）", json.dumps(same_day_change).encode(), "日期必须晚于"),
            ("日期回退", rollback, "日期必须晚于"),
        )]
    return old, before, new, after, failures


def render_report(old, before, new, after, failures):
    added, missing, stock, price, location, group = compare(before, after)
    counts = Counter(price.values())
    changed_prices = [sku for sku, result in price.items() if result in PRICE_RESULTS[:4]]
    lines = ["# 商品快照同步｜离线演练", "",
             f"{old['date']} → {new['date']}；源行 {old['stats']['source_rows']} → {new['stats']['source_rows']}，"
             f"在售规格 {len(before)} → {len(after)}，共同 SKU {len(price)}。", "",
             f"- 新增（仅新批见）**{len(added)}**；本批未见 **{len(missing)}**，不是下架判定。",
             f"- 库存三态变化 **{len(stock)}**；单买价格/核实状态变化 **{len(changed_prices)}**；"
             f"货号或货架变化 **{len(location)}**。以上三项涉及 **{len(set(stock) | set(changed_prices) | set(location))}** 个不同的共同 SKU。",
             f"- 试跑归组/档位字段变化 **{len(group)}**，单列，不计入价格变化。", "",
             "| 状态（全部规格） | 旧批 | 新批 |", "|---|---:|---:|"]
    for field, labels in (("inStock", STOCK), ("priceKind", PRICE)):
        a, b = (Counter(row[field] for row in batch.values()) for batch in (before, after))
        lines.extend(f"| {label} | {a[value]} | {b[value]} |" for value, label in labels.items())
    transitions = Counter((before[sku]["inStock"], after[sku]["inStock"]) for sku in stock)
    lines += ["", "- 库存转移：" + ("；".join(f"{STOCK[a]} → {STOCK[b]}：{n}"
              for (a, b), n in transitions.items()) or "无"),
              "- 共同 SKU 价格分类（每 SKU 一次）：" + "；".join(f"{key} {counts[key]}" for key in PRICE_RESULTS) + "。"]

    def label(row):
        return f"`{row['id']}`" + (f" KW{row['code']}" if row.get("code") else "")

    def show_price(row):
        kind = PRICE[row["priceKind"]]
        return kind if row["price"] is None else f"{kind} ¥{row['price']:.2f}"

    lines += ["", "## 差异示例（每类最多 3 条）", ""]
    lines += [f"- 新增：{label(after[sku])}。" for sku in added[:3]]
    lines += [f"- 本批未见：{label(before[sku])}。" for sku in missing[:3]]
    lines += [f"- 库存：{label(after[sku])}，{STOCK[before[sku]['inStock']]} → {STOCK[after[sku]['inStock']]}。"
              for sku in stock[:3]]
    lines += [f"- 单买价格：{label(after[sku])}，{show_price(before[sku])} → {show_price(after[sku])}（{price[sku]}）。"
              for sku in changed_prices[:3]]
    for sku in location[:3]:
        a, b = before[sku], after[sku]
        lines.append(f"- 货号/货架：{label(a)}，{a.get('code') or '无'} / {a.get('shelf') or '未知'} → "
                     f"{b.get('code') or '无'} / {b.get('shelf') or '未知'}（不是规格消失）。")
    for sku in group[:3]:
        a, b = before[sku], after[sku]
        fields = "、".join(key for key in GROUP_FIELDS if a.get(key) != b.get(key))
        lines.append(f"- 试跑归组：{label(b)}，{fields} 变化；不作为价格或父商品证据。")
    if not any((added, missing, stock, changed_prices, location, group)):
        lines.append("无。")
    outcome = ("较新批次原子替换独立临时目录里的上一版，结果与输入字节一致。" if new["date"] != old["date"]
               else "两个输入解析后的 JSON 相同；接受首份后不再次替换暂存版。")
    lines += ["", "## 批次接受 / 失败保旧", "", f"- {outcome}",
              "- 已接受批次原样或仅换排版重送：解析后的 JSON 相同，无更新；暂存版字节与修改时间未变。"]
    lines += [f"- {label}：已拒绝，上一有效版字节不变（{reason}）。" for label, reason in failures]
    lines += ["", "## 证据边界", "",
              "- 两批按稳定 SKU ID 对照，只证明这两个在售 JSON 的差异。统计自洽和格式合法都不证明平台全集；"
              "无法区分下架、过期、导出遗漏等原因。",
              "- 单买价只比较 `price` + `priceKind`。折扣仅为快照参考，无法核实的价不推断，"
              "价类切换不证明原价被改或顾客当前实付变化；试跑 `offer`、起购量和归组不参与比较。",
              "- 防明显残缺：在非空、结构和统计校验通过后，若新 `source_rows` 或新批保留的旧 SKU 数"
              "低于上一成功批次对应总数的 80%，拒绝整批；恰好 80% 允许。首次无基线，轻微缺漏可能通过，"
              "真实大幅变动也可能被拒；不是平台完整性证明。",
              "- 未实现定时同步、真正下架判定、稳定的父商品归属来源或平台营销条件核验。"
              "同货号、同名及试跑 group 字段不证明父商品；未接入数据库、网络、任务或部署。"]
    return "\n".join(lines) + "\n"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("previous", type=Path)
    parser.add_argument("candidate", type=Path)
    args = parser.parse_args()
    try:
        inputs = (args.previous, args.candidate)
        require(not any(PureWindowsPath(p).drive.startswith("\\\\") for p in inputs),
                "不接受直接 UNC 或 Windows 设备命名空间路径；请指定本机快照")
        sources = [p.resolve(strict=True) for p in inputs]
        require(REPORT.parent.resolve() == REPORT.parent and REPORT.resolve() not in sources,
                "演练报告路径与输入冲突，或目录被重定向")
        report = render_report(*rehearse(*(p.read_bytes() for p in sources))).encode("utf-8")
        REPORT.parent.mkdir(parents=True, exist_ok=True)
        if not REPORT.exists() or REPORT.read_bytes() != report:
            atomic_write(REPORT, report)
    except (OSError, ValueError) as error:
        parser.exit(1, f"演练失败：{error}\n")
    print(f"演练报告：{REPORT}")


if __name__ == "__main__":
    main()
