"""Project full-store preview: reads one inventory workbook; never rewrites it."""
from argparse import ArgumentParser
from collections import Counter
from datetime import date
from decimal import Decimal, InvalidOperation
import json
import os
from pathlib import Path
import re
import tempfile
import unicodedata
import warnings

from openpyxl import load_workbook


ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / "outputs" / "customer_storefront_preview" / "storefront_snapshot.json"
HEADERS = ("sku_id", "商品名称", "规格名称", "店内码/货号", "价格", "折扣价",
           "库存", "售卖状态", "起购数", "是否过期")
PACK_TIERS = {
    "51186993285": ("52830796811", "52830796812"),
    "51188086558": ("52831839443", "52831839444"),
    "51185331395": ("52834971444", "52834971445"),
    "51184874175": ("52832743519",),
    "51194362167": ("51194362168", "51194362169"),
    "51194362170": ("51194362171", "51194362172"),
    "51189678986": ("51189678984", "51189678985"),
    "51180062744": ("51180062745", "51180062746"),
    "51186993245": ("51186993246",),
    "51181657345": ("51181657346", "51181657344", "51181657347"),
    "51192127328": ("51192127329",),
}
SINGLE_BY_BULK = {tier: single for single, tiers in PACK_TIERS.items() for tier in tiers}
BRANDS = ("鲜朗", "冒险与它", "普安特", "麦德氏", "麦斯蒂", "狩猎密码", "顽皮", "小猫班长",
          "妮可露", "皇家", "麦富迪", "诚实一口", "卫仕", "网易严选", "网易天成", "爱肯拿",
          "渴望", "伯纳天纯", "弗列加特", "里兜", "城市理享", "艾尔", "益和", "妙爽", "藻趣儿")


def clean(value):
    return " ".join(str(value if value is not None else "").split())


def numeric(value):
    try:
        parsed = Decimal(clean(value))
    except InvalidOperation:
        return None
    return parsed if parsed.is_finite() else None


def positive_money(value):
    parsed = numeric(value)
    return parsed if parsed is not None and 0 < parsed <= 99999 and parsed == round(parsed, 2) else None


def integer(value):
    parsed = numeric(value)
    return int(parsed) if parsed is not None and 0 <= parsed <= 1000000 and parsed == int(parsed) else None


def get_category(title):
    prefix = re.match(r"^【([^】]+)】", title)
    primary = prefix.group(1) if prefix else title[:34]
    for text in (primary, title):
        if re.search(r"猫砂(盆|铲|垫)|除臭(喷雾|剂|液)|尿垫|航空箱|牵引|猫包|窝垫|玩具|饮水|湿巾|沙发贴|宠物碗|狗厕所|指甲剪|胸背|食盆|项圈|伊丽莎白圈|逗猫棒|[单双]碗|拾便袋|牙[膏刷]|洁耳|绷带|免洗手套|[毛排针齿耳蚤]梳|梳[子毛]|宠物脚垫|刺垫|防猫网|门挡|宠物毛毯|训导拍|宠物奶瓶", text):
            return "用品"
        if re.search(r"化毛(球)?片|化毛膏|益生菌|羊奶粉|猫奶粉|维生素片|营养膏|卵磷脂|牛磺酸片|鱼油胶囊|关节片|营养补充|宠物羊乳酸奶|猫草(种|盆栽)", text):
            return "营养"
        if "猫砂" in text:
            return "猫砂"
        if re.search(r"主食猫(罐|餐包)|猫主食|全价猫|猫全价|猫[鲜湿]粮|猫粮", text) and not re.search(r"替代猫粮|拌猫粮", text):
            return "猫粮"
        if re.search(r"主食犬罐|主食狗饭|全价犬|狗粮|犬粮|狗[狗]?湿粮|犬湿粮", text):
            return "狗粮"
        if re.search(r"小宠零食|仓鼠营养条|狗狗猫咪零食|猫咪狗狗零食|犬猫(?:通用)?零食|猫犬(?:通用)?零食", text):
            return "零食"
        if re.search(r"猫条|猫零食|猫罐|猫冻干", text) and re.search(r"狗条|狗零食|犬零食", text):
            return "零食"
        if re.search(r"狗条|狗零食|犬零食|狗罐|冻干.*狗|磨牙棒|洁齿棒", text):
            return "狗零食"
        if re.search(r"猫条|猫零食|猫罐|猫冻干|猫.*餐包", text):
            return "猫零食"
        if re.search(r"宠物零食|犬猫零食|猫犬零食|冻干|水煮鸡胸", text):
            return "零食"
    return "其他"


def reviewed_groups(payload):
    if payload is None:
        return {}
    groups = payload.get("groups") if isinstance(payload, dict) and payload.get("version") == 1 else None
    if not isinstance(groups, list):
        raise ValueError("商品归属清单格式无效。")
    mapping, used = {}, set()
    for group in groups:
        if not isinstance(group, dict):
            raise ValueError("商品归属清单含无效记录。")
        key, members, unit = group.get("key"), group.get("members"), group.get("tierUnit", "")
        if (not isinstance(key, str) or not re.fullmatch(r"[a-zA-Z0-9_-]{1,80}", key) or key in used
                or not isinstance(members, list) or not members or unit not in ("", "条", "支", "袋", "盒", "个")):
            raise ValueError("商品归属清单的分组、规格列表或单位不合法。")
        used.add(key)
        for sku in members:
            if not isinstance(sku, str) or not re.fullmatch(r"[0-9]{6,24}", sku) or sku in mapping:
                raise ValueError("商品归属清单含重复或无效的规格 ID。")
            mapping[sku] = (key, unit)
    return mapping


def build_snapshot(headers, rows, source_date, photo_keys=None, variant_groups=None):
    names = [clean(v) for v in headers]
    if any(names.count(key) != 1 for key in HEADERS):
        raise ValueError("导出缺少必要列或表头重复；没有替换上一份预览。")
    if photo_keys is not None and names.count("货架码/位置码") != 1:
        raise ValueError("导出缺少唯一的位置码列，无法匹配图片。")
    cols = {key: names.index(key) for key in HEADERS}
    stats = Counter()
    group_by_sku = reviewed_groups(variant_groups)
    products, sources, ids = [], {}, set()
    for line, row in enumerate(rows, 2):
        row = dict(zip(names, row))
        if not any(clean(row.get(key)) for key in cols):
            continue
        sku = clean(row.get("sku_id"))
        if line == 2 and sku.startswith("平台根据商品"):
            continue
        if not re.fullmatch(r"[0-9]{6,24}", sku) or sku in ids:
            raise ValueError(f"第 {line} 行规格 ID 不可用或重复；没有替换上一份预览。")
        ids.add(sku)
        stats["source_rows"] += 1
        if not all(key in row for key in cols):
            raise ValueError(f"第 {line} 行缺少必要列；没有替换上一份预览。")
        state, expiry = clean(row["售卖状态"]), clean(row["是否过期"])
        if state != "售卖中":
            stats["off_sale"] += 1
            continue
        if expiry not in ("", "未过期", "否", "未", "0"):
            stats["expiry_excluded"] += 1
            continue
        name = clean(row["商品名称"])
        if not name:
            raise ValueError(f"第 {line} 行在售商品缺名称；没有替换上一份预览。")
        match = re.fullmatch(r"(?:kw)?(\d{4})", unicodedata.normalize("NFKC", clean(row["店内码/货号"])), re.I)
        code = match.group(1) if match else None
        category = get_category(name)
        # The shop uses the first digit of a four-digit code as the shelf number.
        shelf = int(code[0]) if code and code[0] in "123456" else None
        qty = integer(row["库存"])
        minimum = integer(row["起购数"])
        base = positive_money(row["价格"])
        discount = positive_money(row["折扣价"])
        price, kind, note = None, None, ""
        spec = clean(row["规格名称"])
        # Never infer a single-quantity price from a bulk tier, even at a valid item price.
        if minimum != 1:
            note = f"导出显示 {minimum} 个销售单位起购。单买价格待确认。" if minimum and minimum > 1 else "导出缺少可靠的起购数。单买价格待确认。"
        elif re.search(r"(?:[2-9]\d*|1\d+|[二三四五六七八九十百两]+)\s*[个片袋罐件支条包盒瓶]?\s*起[购买拍订售]", spec):
            note = "规格文字与起购数不一致。单买价格待确认。"
        elif clean(row["折扣价"]) == "无" and base is not None:
            price, kind = base, "regular"
        elif base is not None and discount is not None and discount < base:
            price, kind = discount, "snapshot"
        else:
            note = "导出价格缺失或不一致。单买价格待确认。"
        if sku == "51185971725" and minimum == 50:
            note = "导出只有 50 片起购档；找货页的一片价或一包价待店主核实。"
        product = {
            "id": sku, "code": code, "name": name, "spec": spec,
            "brand": next((brand for brand in BRANDS if brand in name), ""),
            "category": category, "shelf": shelf, "inStock": None if qty is None else qty > 0,
            "price": float(price) if price is not None else None, "priceKind": kind,
        }
        if sku in group_by_sku:
            group, unit = group_by_sku[sku]
            product.update(groupId=group, minimum=minimum)
            if minimum == 1 and price is not None:
                product["offer"] = {"unitPrice": float(price), "minimumTotal": float(price),
                                    "unit": unit, "kind": kind}
            elif (minimum and minimum > 1 and unit
                  and re.match(rf"^{minimum}\s*{re.escape(unit)}\s*起购", spec)
                  and base is not None and clean(row["折扣价"]) == "无"):
                # Proven sales unit and matching minimum only; omit total if price semantics are uncertain.
                product["offer"] = {"unitPrice": float(base), "minimumTotal": float(base * minimum),
                                    "unit": unit, "kind": "regular"}
        if note:
            product["priceNote"] = note
        products.append(product)
        sources[sku] = (minimum, product)
        if photo_keys is not None:
            photo_key = clean(row.get("货架码/位置码")).lower()
            if re.fullmatch(r"csx[0-9]+", photo_key):
                photo_keys[sku] = photo_key
    if not products:
        raise ValueError("没有可展示的在售商品；没有替换上一份预览。")
    for p in products:
        single = sources.get(SINGLE_BY_BULK.get(p["id"]))
        minimum = sources[p["id"]][0]
        if not p.get("groupId") and single and not single[1].get("groupId") and minimum and minimum > 1 and single[0] == 1 and p["code"] and (
                p["code"], p["name"]) == (single[1]["code"], single[1]["name"]):
            p["singleAlternativeId"] = single[1]["id"]
            stats["merged_bulk"] += 1
        else:
            stats["visible"] += 1
            if p["priceKind"] == "regular":
                stats["regular_price"] += 1
            elif p["priceKind"] == "snapshot":
                stats["discount_reference"] += 1
            else:
                stats["pending_price"] += 1
            if not p["code"]:
                stats["no_4digit_code"] += 1
            if p["inStock"] is False:
                stats["sold_out"] += 1
            elif p["inStock"] is None:
                stats["unknown_stock"] += 1
    stats["active_specs"] = len(products)
    groups = {p["groupId"] for p in products if "groupId" in p}
    stats["visible"] -= sum("groupId" in p for p in products) - len(groups)
    group_hints = {(p["code"], p["name"]) for p in products if p.get("groupId") and p.get("code")}
    review = [{"id": p["id"], "code": p["code"], "name": p["name"], "spec": p["spec"]}
              for p in products if not p.get("groupId") and (p["code"], p["name"]) in group_hints]
    stats["reviewed_groups"] = len(groups)
    stats["needs_group_review"] = len(review)
    return {"version": 1, "date": source_date, "products": products, "stats": dict(stats), "groupReview": review}


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("workbook", type=Path)
    parser.add_argument("--photo-workbook", type=Path, help="可选：本地含产品图的对货表")
    parser.add_argument("--variant-groups", type=Path, help="可选：逐规格明确的商品归属证据 JSON")
    args = parser.parse_args()
    if args.variant_groups and args.photo_workbook:
        parser.error("多规格试跑通过独立的首图审核配图，不接入对货表。")
    source = args.workbook.resolve(strict=True)
    found = re.fullmatch(r"(\d{4}-\d{2}-\d{2}) 美团导出商品库存情况\.xlsx", source.name)
    if not found:
        parser.error("请传入带日期的本地美团库存导出。")
    source_date = date.fromisoformat(found.group(1)).isoformat()
    photo_keys = {} if args.photo_workbook else None
    groups = json.loads(args.variant_groups.read_text(encoding="utf-8")) if args.variant_groups else None
    warnings.filterwarnings("ignore", message="Workbook contains no default style")
    with source.open("rb") as stream:
        workbook = load_workbook(stream, read_only=True, data_only=True)
        try:
            sheet = workbook["商品下载"]
            sheet.reset_dimensions()
            rows = iter(sheet.values)
            snapshot = build_snapshot(next(rows, ()), rows, source_date, photo_keys, groups)
        finally:
            workbook.close()
    if args.photo_workbook:
        from product_photos import attach_local_photos

        snapshot["stats"].update(attach_local_photos(
            snapshot["products"], photo_keys, args.photo_workbook.resolve(strict=True)))
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    # Don't replace the snapshot until the complete new workbook has passed validation.
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=OUTPUT.parent, delete=False, suffix=".tmp") as temp:
        staged = Path(temp.name)
        json.dump(snapshot, temp, ensure_ascii=False, separators=(",", ":"))
    try:
        os.replace(staged, OUTPUT.with_name("storefront_snapshot_variant_pilot.json") if args.variant_groups else OUTPUT)
    finally:
        staged.unlink(missing_ok=True)
    print(json.dumps({"date": source_date, **snapshot["stats"]}, ensure_ascii=False))


if __name__ == "__main__":
    main()
