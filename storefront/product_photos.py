"""Attach one supplier photo per confidently matched visible SKU, for local preview."""
import base64
from collections import Counter, defaultdict
from difflib import SequenceMatcher
from io import BytesIO
import posixpath
import re
import unicodedata
from xml.etree import ElementTree as ET
from zipfile import ZipFile

from openpyxl import load_workbook
from PIL import Image, ImageOps


def normalize(text):
    return unicodedata.normalize("NFKC", str(text or "")).lower()


def compact(text):
    text = normalize(text)
    text = re.sub(r"^【[^】]+】", "", text)
    text = re.sub(r"千克|公斤", "kg", text)
    text = re.sub(r"克", "g", text)
    return re.sub(r"[^\w]|_", "", text)


def measurements(text):
    text = normalize(text)
    measures = set()
    for number, unit in re.findall(r"(?<![\d.])(\d+(?:\.\d+)?)\s*(kg|公斤|千克|g|克|ml|毫升|l|升)(?![a-z])", text):
        number = float(number)
        if unit in ("kg", "公斤", "千克", "l", "升"):
            number *= 1000
        measures.add(("ml" if unit in ("ml", "毫升", "l", "升") else "g", number))
    return measures


def dimensions(text):
    return set(re.findall(r"(\d+(?:\.\d+)?)\s*[x×*]\s*(\d+(?:\.\d+)?)", normalize(text)))


def confident_match(product, name, spec):
    # A source key narrows the join; title/spec must still agree.
    source_name, retail_name = compact(name), compact(product["name"])
    source_spec, retail_spec = compact(spec), compact(product["spec"])
    source_sizes = measurements(f"{name} {spec}")
    retail_sizes = measurements(product["spec"]) or measurements(product["name"])
    if source_sizes and retail_sizes and not source_sizes.intersection(retail_sizes):
        return False
    source_dims, retail_dims = dimensions(f"{name} {spec}"), dimensions(product["spec"])
    if source_dims and retail_dims and not source_dims.intersection(retail_dims):
        return False
    colors = r"黑色|白色|红色|蓝色|绿色|粉色|灰色|卡其色|橙色|紫色|黄色|米色|棕色"
    source_colors = set(re.findall(colors, f"{name} {spec}"))
    retail_colors = set(re.findall(colors, product["spec"]))
    if source_colors and retail_colors and not source_colors.intersection(retail_colors):
        return False
    if len(source_name) >= 6 and source_name == retail_name:
        return True
    matcher = SequenceMatcher(None, source_name, retail_name, autojunk=False)
    overlap = matcher.find_longest_match().size
    spec_agrees = len(retail_spec) >= 4 and (
        retail_spec == source_spec or retail_spec in source_name or
        (len(source_spec) >= 4 and source_spec in retail_spec))
    return (overlap >= 9 and matcher.ratio() >= 0.48) or (spec_agrees and overlap >= 5)


def image_entries(archive):
    relationships = {}
    for rel in ET.fromstring(archive.read("xl/_rels/cellimages.xml.rels")):
        path = posixpath.normpath(posixpath.join("xl", rel.attrib.get("Target", "")))
        if re.fullmatch(r"xl/media/[^/]+", path) and rel.attrib.get("TargetMode") != "External":
            relationships[rel.attrib["Id"]] = path
    paths = {}
    id_key = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}embed"
    for pic in ET.fromstring(archive.read("xl/cellimages.xml")).findall(".//{*}pic"):
        props, image = pic.find(".//{*}cNvPr"), pic.find(".//{*}blip")
        if props is not None and image is not None and image.get(id_key) in relationships:
            paths[props.get("name")] = relationships[image.get(id_key)]
    return paths


def thumbnail(archive, name):
    if archive.getinfo(name).file_size > 12_000_000:
        return None
    try:
        with Image.open(BytesIO(archive.read(name))) as source:
            if source.format not in {"JPEG", "PNG", "WEBP"} or source.width * source.height > 24_000_000:
                return None
            image = ImageOps.exif_transpose(source)
            image.thumbnail((240, 240))
            image = image.convert("RGBA" if image.mode == "RGBA" else "RGB")
            out = BytesIO()
            image.save(out, "WEBP", quality=78, method=4)
    except (OSError, Image.DecompressionBombError):
        return None
    return "data:image/webp;base64," + base64.b64encode(out.getvalue()).decode("ascii")


def attach_local_photos(products, source_keys, workbook_path):
    rows = defaultdict(list)
    with workbook_path.open("rb") as stream:
        book = load_workbook(stream, read_only=True)
        try:
            values = iter(book["货品表"].iter_rows(min_row=2, max_col=6, values_only=True))
            headers = next(values)
            if headers[1:6] != ("货号", "货架码", "产品图", "商品名称", "商品规格"):
                raise ValueError("对货表图片来源表头不符，未替换上次快照。")
            for _, key, _, formula, name, spec in values:
                key = normalize(key).strip()
                if re.fullmatch(r"csx[0-9]+", key):
                    found = re.match(r'^=(?:_xlfn\.)?DISPIMG\("([A-Za-z0-9_]+)"', str(formula), re.I)
                    rows[key].append((found.group(1) if found else None, name, spec))
        finally:
            book.close()
    candidates = [p for p in products if not p.get("singleAlternativeId")]
    key_count = Counter(source_keys.get(p["id"]) for p in candidates)
    cached = {}
    coverage = Counter()
    with ZipFile(workbook_path) as archive:
        media = image_entries(archive)
        for product in candidates:
            key = source_keys.get(product["id"])
            matches = rows.get(key, ())
            if not key or len(matches) != 1:
                coverage["photo_no_source"] += 1
                continue
            image_id, name, spec = matches[0]
            if key_count[key] != 1 or not confident_match(product, name, spec):
                coverage["photo_needs_review"] += 1
                continue
            entry = media.get(image_id)
            if entry and entry not in cached:
                cached[entry] = thumbnail(archive, entry)
            if cached.get(entry):
                product["photo"] = cached[entry]
                coverage["with_photo"] += 1
            else:
                coverage["photo_no_source"] += 1
    return dict(coverage)
