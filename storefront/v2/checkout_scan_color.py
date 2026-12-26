"""Vector artwork in tenths of a millimetre, origin at the label's top left."""

import re
from reportlab.lib.colors import HexColor
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics as fm

# Top band / paper / cut line
palette = [
    ("#FFCF27", "#FFF9E8", "#DAB53D"),
    ("#FFAFC1", "#FFF4F5", "#DB899E"),
    ("#87E4BC", "#EEFBF6", "#62B498"),
    ("#8FD6FF", "#F0F9FF", "#69B4D9"),
    ("#FFAD5F", "#FFF5E9", "#D88A43"),
    ("#C9B0FF", "#F7F2FF", "#A18AD3"),
]


def draw(c, x, y, r, title, spec, fit, proof=False):
    c.saveState()
    c.translate(x * mm, y)
    c.scale(mm / 10, -mm / 10)
    c.setLineCap(1)
    c.setLineJoin(1)
    brown = "#38241C"
    white = "#FFFFFF"
    accent, paper, edge = palette[r["shelf"] - 1]

    def paint(f, st=None, w=1):
        if f:
            c.setFillColor(HexColor(f))
        if st:
            c.setStrokeColor(HexColor(st))
            c.setLineWidth(w)
        return dict(fill=int(bool(f)), stroke=int(bool(st)))

    def box(x, y, w, h, r, f, st=None, weight=1):
        c.roundRect(x, y, w, h, r, **paint(f, st, weight))

    def dot(x, y, r, f, st=None, weight=1):
        c.circle(x, y, r, **paint(f, st, weight))

    def line(x, y, a, b, col, w):
        paint(None, col, w)
        c.line(x, y, a, b)

    def text(x, y, s, size, col=brown, font="Bold", align="left", width=210):
        c.saveState()
        c.translate(x, y)
        c.scale(1, -1)
        len_text = fm.stringWidth(s, font, size)
        c.scale(min(1, width / len_text), 1)
        c.setFont(font, size)
        paint(col)
        {"mid": c.drawCentredString, "left": c.drawString, "end": c.drawRightString}[
            align
        ](0, 0, s)
        c.restoreState()

    def path(pts, f, st=None, w=1):
        p = c.beginPath()
        p.moveTo(*pts[0])
        for z in pts[1:]:
            if len(z) == 2:
                p.lineTo(*z)
            else:
                p.curveTo(*z)
        p.close()
        c.drawPath(p, **paint(f, st, w))

    def paw(x, y, s, col, rot=0):
        c.saveState()
        c.translate(x, y)
        c.rotate(rot)
        c.scale(s, s)
        for a, b in [(-13, 0), (-5, -9), (5, -9), (13, 0)]:
            dot(a, b, 4.35, col)
        path(
            [
                (-10, 8),
                (-6, -4, 6, -4, 10, 8),
                (14, 17, 5, 14, 0, 13),
                (-6, 14, -14, 17, -10, 8),
            ],
            col,
        )
        c.restoreState()

    def cat(x, y, s, col, fur):
        c.saveState()
        c.translate(x, y)
        c.scale(s, s)
        path(
            [
                (-25, -1),
                (-26, -10, -26, -20, -23, -25),
                (-21, -29, -13, -22, -8, -17),
                (0, -19, 4, -18, 9, -17),
                (14, -21, 22, -30, 24, -25),
                (26, -15, 26, -8, 25, -2),
                (33, 26, -33, 26, -25, -1),
            ],
            fur,
            col,
            3.1,
        )
        for a in [-1, 1]:
            dot(a * 10, -2, 2.4, col)
            dot(a * 16, 4, 3.2, "#FFA28C")
            line(a * 18, -17, a * 20, -12, "#FFA28C", 2.8)
            line(a * 1, 2, a * 2, 2, col, 2)
            p = c.beginPath()
            p.moveTo(0, 3)
            p.curveTo(0, 7, 5 * a, 8, 6 * a, 4)
            c.drawPath(p, **paint(None, col, 1.9))
        c.restoreState()

    def dog():
        path(
            [(-26, 0), (-25, -32, 25, -32, 26, 0), (29, 28, -29, 28, -26, 0)],
            white,
            brown,
            3,
        )
        for a in (-1, 1):
            c.saveState()
            c.scale(a, 1)
            path(
                [(14, -19), (23, -28, 35, -9, 31, 1), (27, 9, 19, 0, 14, -19)],
                "#BA7040",
                brown,
                3,
            )
            dot(10, -3, 2.6, brown)
            dot(15, 4, 3, "#FFAB92")
            c.restoreState()
        box(-4, -1, 8, 6, 3, brown)
        box(-4, 6, 8, 8, 4, "#F98779", brown, 1.8)
        path([(-7, 4), (-5, 9, -1, 8, 0, 4), (1, 8, 5, 9, 7, 4)], white, brown, 1.8)

    # Mascots remain outside the white, four-module QR quiet zone.
    box(0, 0, 450, 300, 0, paper)
    box(0, 0, 450, 60, 0, accent)
    cat_or_dog = re.search("狗|犬|猫", (r.get("category") or "") + r["name"])
    puppy = cat_or_dog[0] != "猫" if cat_or_dog else int(r["kw"]) % 2 == 0
    if puppy:
        c.saveState()
        c.translate(273, 36)
        c.scale(1.09, 1.09)
        dog()
        c.restoreState()
    else:
        cat(273, 40, 1.18, brown, white)
    for t in [257, 288]:
        box(t - 7, 52, 14, 11, 5, white, brown, 2.6)
    box(312, 9, 127, 42, 21, brown)
    text(375, 39, "KW" + r["kw"], 24, accent, "Helvetica-Bold", "mid", 118)
    if fm.stringWidth(title, "Bold", 28) <= 235:
        text(10, 40, title, 28, width=221)
    else:
        for i, part in enumerate(fit(title, 7, 30, "Bold", 2)):
            text(10, 25 + i * 26, part, 24, width=221)
    size = 7.0
    while True:
        parts = fit(spec, size, 20.8, "Bold", 3)
        if "".join(parts) == spec:
            break
        size -= 0.2
        if size < 5.5:
            raise ValueError("Specification too long: " + r["kw"])
    for i, part in enumerate(parts):
        text(
            336,
            110 + (i - (len(parts) - 1) / 2) * 26,
            part,
            size * 10 / mm,
            brown,
            "Bold",
            "mid",
            208,
        )
    price = "¥%.2f" % (r["cents"] / 100)
    text(336, 190, price, 54, "#C64422", "Helvetica-Bold", "mid", 206)
    unit = "每" + r["unit"]
    if r["minimum"] > 1:
        unit += " · %d%s起" % (r["minimum"], r["unit"])
    text(336, 219, unit, 22, brown, "CN", "mid")
    box(242, 232, 188, 51, 24, accent)
    paw(274, 256, 0.87, brown, -15)
    text(302, 266, "扫码加购", 26)
    box(5, 65, 220, 220, 0, white)
    if proof:
        paw(115, 174, 2.0, "#DCE0DF", 15)
        text(115, 242, "扫码区示意", 17, "#88918F", "CN", "mid")
    box(0, 0, 450, 300, 0, None, edge, 1.5)
    c.restoreState()
