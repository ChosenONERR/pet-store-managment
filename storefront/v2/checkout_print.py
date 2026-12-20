"""Internal pilot only. Read the validated print job on stdin, never log scenes."""
import base64
import io
import json
import sys
from reportlab.graphics.barcode import qrencoder
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from PIL import Image, ImageDraw


def matrix(scene):
    qr = qrencoder.QRCode(None, qrencoder.QRErrorCorrectLevel.M)
    qr.addData(scene)
    qr.make()
    n = qr.getModuleCount()
    return n + 8, [(x+4, y+4) for y in range(n) for x in range(n) if qr.isDark(y, x)]


def render(job):
    for key, suffix in [("CN", ""), ("Bold", "bd")]:
        pdfmetrics.registerFont(TTFont(key, "C:/Windows/Fonts/msyh"+suffix+".ttc"))
    full = job["mode"] == "full"
    rows = [r for r in job["rows"] if r["scene"]]
    c = canvas.Canvas("labels.pdf" if full else "kw.pdf", pagesize=A4)
    c.setTitle("宠速星 | 试点价签" if full else "宠速星 | 货号补贴")
    images = {}

    def text(x, y, value, size, font="CN", width=170, gray=0, align="left"):
        length = pdfmetrics.stringWidth(value, font, size) / mm
        if length > width:
            raise ValueError("超出版心，请缩短文案")
        c.setFillGray(gray)
        c.setFont(font, size)
        offset = length / 2 if align == "center" else 0
        c.drawString((x-offset)*mm, A4[1]-y*mm, value)

    def box(x, y, w, h):
        c.setLineWidth(.32)
        c.setStrokeGray(.56)
        c.rect(x*mm, A4[1]-(y+h)*mm, w*mm, h*mm, stroke=1, fill=0)

    def kw(x, y, r):
        box(x, y, 13, 5)
        text(x+6.5, y+3.4, "KW"+r["kw"], 6.5, "Helvetica", 12, .28, "center")

    def label(x, y, r):
        box(x, y, 45, 30)
        kw(x+32, y, r)
        text(x+1.7, y+4.5, r["title"], 9, "Bold", 29.5)
        text(x+33, y+10.2, r["variant"], 8, "CN", 21.5, 0, "center")
        price = "¥%.2f" % (r["cents"]/100)
        text(x+33, y+18, price, 17, "Helvetica-Bold", 21.5, 0, "center")
        text(x+33, y+22.3, "每"+r["unit"], 7, "CN", 21, .2, "center")
        text(x+33, y+27.3, "内测扫码", 7, "CN", 21, 0, "center")
        n, dots = matrix(r["scene"])
        image = Image.new("1", (n*8, n*8), 1)
        pen = ImageDraw.Draw(image)
        c.setFillGray(0)
        path = c.beginPath()
        step = 22*mm/n
        for i, j in dots:
            pen.rectangle((8*i, 8*j, 8*i+7, 8*j+7), fill=0)
            path.rect((x+.5)*mm+i*step, A4[1]-(y+6.5)*mm-(j+1)*step, step, step)
        c.drawPath(path, stroke=0, fill=1)
        buf = io.BytesIO()
        image.save(buf, format="PNG")
        images[r["kw"]] = base64.b64encode(buf.getvalue()).decode("ascii")

    text(22, 21, "宠速星    /    五、六号货架", 10, "Bold")
    text(22, 33, "单品价签   ·   内测样张" if full else "贴签货号   ·   单独补打", 21, "Bold")
    text(22, 42, job["day"]+"    /    A4 实际大小 100% 打印，关闭适应页面。仅供内测，不可贴给顾客。", 9)
    c.setLineWidth(.75)
    c.line(22*mm, A4[1]-47*mm, 188*mm, A4[1]-47*mm)
    y = 58
    if full:
        for shelf in sorted({r["shelf"] for r in rows}):
            group = [r for r in rows if r["shelf"] == shelf]
            text(22, y, "%02d   /   %d 张" % (shelf, len(group)), 11, "Bold")
            y += 5
            for i, r in enumerate(group):
                label(22+60.5*(i % 3), y+35*(i//3), r)
            y += 35*((len(group)+2)//3)+7
        if y > 246:
            raise ValueError("试点超出单页范围，请分批")
    text(22, y, "货号补贴   /   13 × 5 mm", 10, "Bold")
    for i, r in enumerate(rows):
        kw(22+15*(i % 11), y+5+8*(i//11), r)
    text(22, y+24, "只换货号时，裁下对应小条，覆盖原签右上角。换商品或调价请更换整张。", 9)
    text(22, 276, "内测码不支持微信直达商品。", 9, "Bold")
    box(143, 271, 45, 6)
    text(165.5, 275.1, "校准宽度 45 mm", 7, "CN", 43, .15, "center")
    c.showPage()
    c.save()
    return images


if __name__ == "__main__":
    json.dump(render(json.load(sys.stdin)), sys.stdout)
