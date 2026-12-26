"""Print only the matched, unaltered release images. No raw previews."""
import io
import hashlib
import json
import sys
from pathlib import Path

import checkout_scan_labels as template
from PIL import Image, ImageDraw
from pypdf import PdfReader
import pypdfium2 as pdfium
from reportlab import rl_config

rl_config.useA85 = False
root = Path(sys.argv[1])
check = sys.argv[2] == "check"
selected = sys.argv[2] == "selected"
job = template.job = json.load(sys.stdin.buffer)
rows = job["rows"]
supplement = root.name == "kw5131_5133"
if selected:
    if not __debug__ or not 1 <= len(rows) <= 32 or not job["color"] or not job["wechat"]:
        raise ValueError("Invalid reprint job")
elif supplement:
    assert [r["kw"] for r in rows] == ["5131", "5132", "5133"]
    assert all(r["shelf"] == 5 for r in rows)
else:
    assert len(rows) == len({r["kw"] for r in rows}) == 765
output = io.BytesIO()
c = template.c = template.canvas.Canvas(output, pagesize=template.A4, pageCompression=1)
c.setTitle("星伴宠物生活馆 | 微信扫码加购 · 六色货架价签")
pages = []
if check:
    original = template.label

    def dry(x, y, row, page):
        original(x, y, row, page, proof=True)
        page.append((x+.5, y+6.5, row["kw"]))

    template.label = dry
else:
    for row in rows:
        path = root / "codes" / ("KW"+row["kw"]+".jpg")
        if selected:
            path = Path(row["image"])
            assert path.name == "KW"+row["kw"]+".jpg"
            assert hashlib.sha256(path.read_bytes()).hexdigest() == row["digest"]
        else:
            assert path == Path(row["image"])
        with Image.open(path) as im:
            assert im.format == "JPEG" and im.size == (640,640)
            im.load()

if selected:
    template.header("按需补打", "微信正式码  /  本页 %d 张" % len(rows), "单张 45 × 30 mm   /   沿色框裁切")
    entries = []
    for i, row in enumerate(rows):
        template.label(10.5+48*(i % 4), 27+32*(i//4), row, entries)
    template.finish(pages, 1, entries)
else:
    template.shelf_pages(pages)
c.save()
assert [kw for page in pages for _, _, kw in page] == [r["kw"] for r in rows]
result = output.getvalue()
pdf = PdfReader(io.BytesIO(result))
doc = pdfium.PdfDocument(result)
assert len(pages) == len(pdf.pages) == len(doc)
items = {r["kw"]:r for r in rows}
proofs = []
for i, entries in enumerate(pages):
    page = pdf.pages[i]
    assert all(abs(x-y) < .01 for x,y in zip((float(page.mediabox.width),float(page.mediabox.height)),template.A4))
    text = page.extract_text()
    if not check:
        objects = page["/Resources"]["/XObject"]
        images = [objects[args[0]] for args,op in page.get_contents().operations if op == b"Do"]
        assert len(images) == len(entries)
    for j, (_, _, kw) in enumerate(entries):
        assert "KW"+kw in text and ("%.2f" % (items[kw]["cents"]/100)) in text
        if not check:
            data = images[j].get_data()
            assert data == Path(items[kw]["image"]).read_bytes(), "Code image mismatch at "+kw
            if selected:
                assert hashlib.sha256(data).hexdigest() == items[kw]["digest"]
    if not check or i in (0,len(pages)-1):
        pg = doc[i]
        bitmap = pg.render(scale=2)
        img = bitmap.to_pil().convert("RGB")
        pen = ImageDraw.Draw(img)
        for x,y,kw in entries:
            box = tuple(round(k*template.mm*2) for k in (x,y,x+22,y+22))
            if not check:
                low,high = img.crop(box).convert("L").getextrema()
                assert low < 65 and high > 215
                pen.rectangle(box,fill="#EEECE6")
        if i in (0,len(pages)-1):
            img.thumbnail((835,1180))
            proofs.append(img)
        bitmap.close()
        pg.close()
doc.close()
if selected:
    sys.stdout.buffer.write(result)
    sys.exit(0)
if not check:
    for i,img in enumerate(proofs):
        with (root / ("masked-%d.png"%i)).open("xb") as f:
            img.save(f,format="PNG")
    name = "wechat-kw5131-5133.pdf" if supplement else "wechat-shelves-765.pdf"
    with (root/name).open("xb") as f:
        f.write(result)
print("OK",len(rows),"labels",len(pages),"A4 pages", "preflight" if check else "verified")
