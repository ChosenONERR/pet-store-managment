"""Print offline to a new batch directory only. Never log or preview raw codes."""
import io
import json
import re
import sys
from pathlib import Path

from checkout_print import matrix, pdfmetrics, TTFont, mm, canvas, A4
from PIL import ImageDraw
import pypdfium2 as pdfium

for font, suffix in (("CN", ""), ("Bold", "bd")):
    pdfmetrics.registerFont(TTFont(font, "C:/Windows/Fonts/msyh"+suffix+".ttc"))

ink = muted = "#000000"
Y = A4[1]


def rect(x, y, w, h, fill=None, stroke=None):
    if fill:
        c.setFillColor(fill)
    if stroke:
        c.setStrokeColor(stroke)
    c.rect(x*mm, Y-(y+h)*mm, w*mm, h*mm, fill=bool(fill), stroke=bool(stroke))


def text(x, y, s, size, width, font="CN", color=ink, center=False):
    length = pdfmetrics.stringWidth(s, font, size)/mm
    if length > width+.01:
        raise ValueError("Text overflow at %.1f, %.1f" % (x, y))
    c.setFillColor(color)
    c.setFont(font, size)
    c.drawString((x-length/2 if center else x)*mm, Y-y*mm, s)


def fit(s, size, width, font="CN", lines=1):
    result = [""]
    for char in s:
        if pdfmetrics.stringWidth(result[-1]+char, font, size) <= width*mm:
            result[-1] += char
        elif len(result) < lines:
            result.append(char)
        else:
            while pdfmetrics.stringWidth(result[-1]+"…", font, size) > width*mm:
                result[-1] = result[-1][:-1]
            result[-1] += "…"
            break
    return result


def header(title, info, note):
    c.setLineWidth(.4)
    rect(10.5, 9, .6, 12, ink)
    text(16, 13, "星伴宠物生活馆    /    "+job["day"], 9, 104, "Bold", muted)
    text(16, 21, title, 17, 101, "Bold")
    text(120, 13, info, 10, 80, "Bold")
    text(120, 20, note, 8.5, 80, color=muted)


def label(x, y, r, page, proof=False):
    name = re.sub(r"\s+", " ", r["name"]).strip()
    tag = re.match(r"【([^】]+)】", name)
    title = r.get("title") or (tag.group(1) if tag and 4 <= len(tag.group(1)) <= 10 and
        not re.search("新品|热销|全面营养|规格可选|品牌直供|爆款|福利|特价",tag.group(1))
        else name.replace("【","").replace("】"," ").strip())
    spec = r.get("variant") or r["spec"].strip()
    if not spec:
        spec = "单一规格"
    if job.get("color"):
        from checkout_scan_color import draw
        draw(c, x, Y-y*mm, r, title, spec, fit, proof)
        if proof:
            return
    else:
        rect(x, y, 45, 30, stroke=ink)
        rect(x+32, y, 13, 5, stroke=ink)
        text(x+38.5, y+3.55, "KW"+r["kw"], 7.4, 12, "Helvetica-Bold", center=True)
        if pdfmetrics.stringWidth(title, "Bold", 8.6) <= 30*mm:
            text(x+1.3, y+4.35, title, 8.6, 30, "Bold")
        else:
            for i, part in enumerate(fit(title, 7, 30, "Bold", 2)):
                text(x+1.3, y+2.85+i*2.95, part, 7, 30, "Bold")
        variant = fit(spec, 7, 20.8, lines=3)
        for i, part in enumerate(variant):
            center = 9.9 if r.get("title") else 11.6
            text(x+33.5, y+center+2.85*(i-(len(variant)-1)/2), part, 7, 20.8, center=True)
        price = "¥%.2f" % (r["cents"]/100)
        size = min(16, 20.6*mm/pdfmetrics.stringWidth(price, "Helvetica-Bold", 1))
        text(x+33.5, y+19.6, price, size, 20.7, "Helvetica-Bold", center=True)
        unit = "每"+r["unit"]
        if r["minimum"] > 1:
            unit += " · %d%s起" % (r["minimum"], r["unit"])
        text(x+33.5, y+23.4, unit, 6.8, 21, color=muted, center=True)
        text(x+33.5, y+27.7, "扫码加购", 7.2, 21, "Bold", center=True)
    if job.get("wechat"):
        c.drawImage(r["image"], (x+.5)*mm, Y-(y+28.5)*mm, 22*mm, 22*mm)
        page.append((x+.5, y+6.5, r["kw"]))
        return
    n, dots = matrix(r["scene"])
    step = 22*mm/n
    path = c.beginPath()
    for i, j in dots:
        path.rect((x+.5)*mm+i*step, Y-(y+6.5)*mm-(j+1)*step, step, step)
    c.setFillColor("#000000")
    c.drawPath(path, fill=1, stroke=0)
    page.append((x+.5, y+6.5, r["scene"]))


def finish(pages, number, items):
    text(10.5, 290, "A4  /  按实际大小 100% 打印，不缩放", 8, 80, color=muted)
    text(96, 290, "%02d" % number, 9, 10, "Bold")
    rect(154.5, 286, 45, 6, stroke=muted)
    text(177, 290, "校准宽度 45 mm", 7, 43, center=True)
    c.showPage()
    pages.append(items)


def sample_pages(pages):
    header("扫码加购实测  /  12 张", "双微信预览版  /  购物车内扫码", "仅用于实测，不贴货架。无需支付。")
    items = []
    for idx, shelf in enumerate([5, 6]):
        rows = [r for r in job["sample"] if r["shelf"] == shelf]
        assert len(rows) == 6
        y = 37+idx*87
        text(20, y, "%d 号货架" % shelf, 11, 48, "Bold")
        rect(46, y-1, 144, .15, ink)
        for i, r in enumerate(rows):
            label(20+62.5*(i % 3), y+6+35*(i//3), r, items)
    rect(10.5, 209, 189, 56, stroke=ink)
    text(18, 220, "在小程序里打开购物车，点击「扫码加购」", 13, 169, "Bold")
    for i, s in enumerate([
            "01    选购物车里没有的商品。连扫两次 5001，数量应为 2。点「撤销本次」，数量应回到 1。",
            "02    分别扫 5004 和 5006，确认 L 码、M 码分成两行。再扫 6044，核对猫砂垫规格。",
            "03    5003 仅剩一件，第二次扫码应拦截。扫无关码不应加购。结束后只移除本次加购的商品。"]):
        text(18, 232+11*i, s, 9.2, 172)
    finish(pages, 1, items)


def shelf_pages(pages):
    for shelf in range(1, 7):
        rows = [r for r in job["rows"] if r["shelf"] == shelf]
        for offset in range(0, len(rows), 32):
            batch = rows[offset:offset+32]
            title = "%d 号货架    /    %s - %s" % (shelf, batch[0]["kw"], batch[-1]["kw"])
            if job.get("color"):
                kind = "微信正式码" if job.get("wechat") else "正式价签"
                header(title, kind+"  /  本页 %d 张" % len(batch), "单张 45 × 30 mm   /   沿色框裁切")
            else:
                header(title, "待接入  /  本页 %d 张" % len(batch), "服务端绑定并试扫通过后再批量打印。")
            items = []
            for i, r in enumerate(batch):
                label(10.5+48*(i % 4), 27+32*(i//4), r, items)
            finish(pages, len(pages)+1, items)


def review_pages(pages):
    for off in range(0, len(job["hold"]), 22):
        batch = job["hold"][off:off+22]
        header("未出签明细  /  共 %d 项" % len(job["hold"]), "核对货号、规格后再补打", "缺货商品待补货后重新核对库存。")
        rect(10.5, 27, 189, 9, stroke=ink)
        cols = [(12, 14), (28, 22), (53, 88), (144, 54)]
        for (x, width), s in zip(cols, ["货号", "原因", "商品", "规格"]):
            text(x, 33, s, 9, width, "Bold")
        for i, row in enumerate(batch):
            y = 36+11*i
            if i % 2:
                rect(10.5, y, 189, 11, stroke=ink)
            for (x, width), s in zip(cols, [row["kw"] or "-", row["reason"], row["name"], row["spec"] or "-"]):
                for index, line in enumerate(fit(s, 8.2, width, lines=2)):
                    text(x, y+4.3+index*4, line, 8.2, width)
        finish(pages, len(pages)+1, [])


def verify(data, pages, name):
    import zxingcpp
    doc = pdfium.PdfDocument(data)
    assert len(doc) == len(pages)
    count = 0
    for i, items in enumerate(pages):
        page = doc[i]
        assert abs(page.get_width()-A4[0]) < .01 and abs(page.get_height()-A4[1]) < .01
        bitmap = page.render(scale=2)
        img = bitmap.to_pil().convert("RGB")
        red, green, blue = img.split()
        if not job.get("color") and (red.tobytes() != green.tobytes() or red.tobytes() != blue.tobytes()):
            raise ValueError("Color on page %d" % (i+1))
        pen = ImageDraw.Draw(img)
        for x, y, expected in items:
            box = tuple(round(z*mm*2) for z in (x, y, x+22, y+22))
            found = zxingcpp.read_barcode(img.crop(box), formats=zxingcpp.BarcodeFormat.QRCode)
            if not found or found.text != expected:
                raise ValueError("Barcode mismatch at page %d" % (i+1))
            count += 1
            pen.rectangle(box, fill="#EEECE6")
        if not job.get("color") and (i == 0 or i+1 == len(pages)):
            img.thumbnail((910, 1288))
            img.save("%s-%02d-check.png" % (name, i+1))
        bitmap.close()
        page.close()
    doc.close()
    print(name, len(pages), count)


def color_proof():
    """Render six actual layouts, without ever drawing a code on this sheet."""
    global c
    out = io.BytesIO()
    c = canvas.Canvas(out, pagesize=(153*mm, 88*mm))
    c.translate(0, 88*mm-Y)
    text(5, 7, "星伴宠物生活馆   /   六色价签预览", 10, 100, "Bold", "#38241C")
    text(109, 7, "示意图  ·  不可扫码", 7.5, 40, color="#786658")
    for i, preferred in enumerate(["1003", "2001", "3001", "4001", "5001", "6001"]):
        rows = [r for r in job["rows"] if r["shelf"] == i+1]
        row = next((r for r in rows if r["kw"] == preferred), rows[0])
        label(5+49*(i%3), 12+34*(i//3), row, [], proof=True)
    text(5, 83, "单张 45 × 30 mm    /    正式文件请用 A4 纸按实际大小打印", 7, 143, color="#786658")
    c.save()
    doc = pdfium.PdfDocument(out.getvalue())
    bitmap = doc[0].render(scale=3.5)
    with Path("shelves-color-01-check.png").open("xb") as file:
        bitmap.to_pil().save(file, format="PNG")
    bitmap.close()
    doc.close()


if __name__ == "__main__":
    job = json.load(sys.stdin.buffer)
    documents = {}
    jobs = [("sample-bw", "扫码加购实测", sample_pages),
            ("shelves-bw", "全店货架价签（待接入）", shelf_pages)]
    if job.get("color"):
        jobs = [("shelves-color-01", "货架价签 · 六色探头店员", shelf_pages)]
        if Path("shelves-color-01.pdf").exists():
            raise FileExistsError("彩色价签已生成，不覆盖")
    elif not Path("review.pdf").exists():
        jobs.append(("review", "未出签明细", review_pages))
    for name, title, build in jobs:
        if Path(name+".pdf").exists():
            continue
        out = io.BytesIO()
        c = canvas.Canvas(out, pagesize=A4, pageCompression=1)
        c.setTitle("星伴宠物生活馆 | "+title)
        pages = []
        build(pages)
        c.save()
        documents[name] = out.getvalue()
        verify(documents[name], pages, name)
    if job.get("color"):
        color_proof()
    for name, data in documents.items():
        with Path(name+".pdf").open("xb") as file:
            file.write(data)
