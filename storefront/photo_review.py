"""Review a first photo and approve its gallery against the local variant pilot."""
from argparse import ArgumentParser
from base64 import b64decode, b64encode
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import tempfile

from openpyxl import load_workbook
from PIL import Image

from catalog_gallery import PREVIEW, read_images


SHEET = "首图审核"
HEADERS = ("货号", "商品", "规格", "待确认首图", "店主决定", "图集来源及说明", "规格 ID", "图集核对码")
CHOICES = ("挂这张", "不挂", "换图")
IDENTITY = ("id", "code", "spec", "name")


def checked_identity(by_id, evidence, label):
    if not isinstance(evidence, dict) or not isinstance(evidence.get("id"), str):
        raise ValueError(f"{label}缺少规格身份。")
    sku = evidence["id"]
    p = by_id.get(sku)
    if not p or p.get("singleAlternativeId") or any(k not in evidence or evidence[k] != p[k] for k in IDENTITY):
        raise ValueError(f"{label} {sku} 已下架或名称、货号、规格已变；请重新核对。")
    return {k: p[k] for k in IDENTITY}


def review_rows(snapshot, manifest, directory):
    entries = manifest.get("products") if isinstance(manifest, dict) and manifest.get("version") == 2 else None
    if not isinstance(entries, list) or not 1 <= len(entries) <= 40:
        raise ValueError("请使用 1–40 个规格的本地审图清单。")
    by_id = {p["id"]: p for p in snapshot["products"]}
    if len(by_id) != len(snapshot["products"]):
        raise ValueError("库存快照存在重复规格 ID，停止审图。")
    seen, rows = set(), []
    for entry in entries:
        target = checked_identity(by_id, entry, "待配图规格")
        sku = target["id"]
        if sku in seen:
            raise ValueError(f"待配图规格 {sku} 重复。")
        seen.add(sku)
        source = checked_identity(by_id, entry["source"], "图片来源规格") if "source" in entry else target
        names = entry["images"]
        photo, gallery = read_images(names, directory) if names is not None else (None, [])
        # Pin the source and the order/content of every image that approval will attach.
        token = sha256(json.dumps([source, photo, gallery], separators=(",", ":")).encode("ascii")).hexdigest()[:20]
        source_label = f"拟共用 KW{source['code']}（{source['spec']}）" if source["id"] != sku else "本款展示图"
        count_label = f"共 {len(gallery)} 张" if gallery else "图集待补"
        rows.append({**target, "thumbnail": photo, "gallery": gallery, "token": token,
                     "reason": f"{source_label}，{count_label}。{entry['reason']}"})
    return rows


def apply_rows(snapshot, candidates, decisions):
    by_id = {row["id"]: row for row in candidates}
    approved, seen, counts = {}, set(), {choice: 0 for choice in CHOICES}
    for code, name, spec, _, choice, _, sku, token in decisions:
        if choice is None or (isinstance(choice, str) and not choice.strip()):
            continue
        if not isinstance(choice, str) or choice.strip() not in CHOICES or type(sku) is not str or sku in seen:
            raise ValueError("审核表存在无效决定或重复规格，本次未写入预览。")
        choice = choice.strip()
        seen.add(sku)
        row = by_id.get(sku)
        if not row or (code, name, spec or "", token) != (row["code"], row["name"], row["spec"], row["token"]):
            raise ValueError(f"规格 {sku} 的身份、图片来源或图集已变化，本次未写入预览。")
        if choice == "挂这张" and not row["gallery"]:
            raise ValueError(f"规格 {sku} 尚无候选图，不能选「挂这张」。")
        if choice == "挂这张":
            approved[sku] = {"photo": row["thumbnail"], "gallery": row["gallery"]}
        counts[choice] += 1
    # The variant source has no review results; regenerate the image layer from this workbook.
    return {**snapshot, "products": [{**p, **approved.get(p["id"], {})} for p in snapshot["products"]]}, counts


def read_decisions(path):
    book = load_workbook(path, read_only=True, data_only=False)
    try:
        sheet = book[SHEET]
        if tuple(cell.value for cell in sheet[5][1:9]) != HEADERS:
            raise ValueError("审核表表头不匹配，本次未写入预览。")
        values = []
        for cells in sheet.iter_rows(min_row=6, min_col=2, max_col=9):
            if any(cell.data_type == "f" for cell in cells):
                raise ValueError("审核表只能填写静态值，不接收公式。")
            values.append(tuple(cell.value for cell in cells))
        return values
    finally:
        book.close()


def workbook_row(row):
    public = {k: v for k, v in row.items() if k not in ("gallery", "thumbnail")}
    if row["thumbnail"]:
        with Image.open(BytesIO(b64decode(row["thumbnail"].split(",", 1)[1]))) as original:
            png = BytesIO()
            original.save(png, "PNG")
            public["thumbnail"] = "data:image/png;base64," + b64encode(png.getvalue()).decode("ascii")
            public["size"] = list(original.size)
    return public


def write_json(path, payload):
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", dir=path.parent, suffix=".tmp", delete=False) as stage:
        json.dump(payload, stage, ensure_ascii=False, separators=(",", ":"))
    os.replace(stage.name, path)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("--apply", metavar="XLSX", type=Path)
    parser.add_argument("--isolated-snapshot", metavar="JSON", type=Path,
                        help="使用指定快照，产物只写清单所在的独立预览子目录，不覆盖旧文件")
    args = parser.parse_args()
    path = args.manifest.resolve(strict=True)
    output_dir = PREVIEW
    if args.isolated_snapshot:
        if path.parent.parent != PREVIEW.resolve():
            parser.error("隔离审图清单须位于找货预览目录下的独立子目录。")
        output_dir = path.parent
    raw = (args.isolated_snapshot or PREVIEW / "storefront_snapshot_variant_pilot.json").read_bytes()
    snapshot = json.loads(raw)
    if args.isolated_snapshot and any("photo" in p or "gallery" in p for p in snapshot["products"]):
        parser.error("隔离审图必须用不含图片的基础快照，不能将旧图片混作本批审批结果。")
    candidates = review_rows(snapshot, json.loads(path.read_text(encoding="utf-8")), path.parent)

    def save(name, payload):
        if args.isolated_snapshot:
            encoded = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
            with (output_dir / name).open("x", encoding="utf-8") as file:
                file.write(encoded)
        else:
            write_json(output_dir / name, payload)

    if args.apply:
        enriched, counts = apply_rows(snapshot, candidates, read_decisions(args.apply))
        enriched["photoPilotSource"] = sha256(raw).hexdigest()
        if args.isolated_snapshot:
            enriched["photoReviewSource"] = enriched["photoPilotSource"]
        save("storefront_snapshot_review_pilot.json", enriched)
        print(json.dumps(counts, ensure_ascii=False))
    else:
        save("photo_review_input.json", {
            "date": snapshot["date"], "sheet": SHEET, "headers": HEADERS, "choices": CHOICES,
            "rows": [workbook_row(row) for row in candidates],
        })
        print(f"{len(candidates)} 条审图记录，{sum(bool(row['gallery']) for row in candidates)} 组候选图集。")


if __name__ == "__main__":
    main()
