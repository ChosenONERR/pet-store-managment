"""Local fallback when native workbook export cannot finish. No approval writes."""
import json
from pathlib import Path
from sys import argv
from base64 import b64decode
from io import BytesIO
from openpyxl import Workbook
from openpyxl.drawing.image import Image
from openpyxl.styles import Alignment, Font, PatternFill, Border, Side
from openpyxl.worksheet.datavalidation import DataValidation
from catalog_gallery import PREVIEW

folder = Path(argv[1]).resolve(strict=True)
if folder.parent != PREVIEW or not folder.name.startswith("shop_review_20261212-"):
    raise ValueError("仅限本批审核目录")
data = json.loads((folder / "photo_review_input.json").read_bytes())
rows = data["rows"]
book = Workbook()
sheet = book.active
sheet.title = data["sheet"]
sheet.freeze_panes = "A6"
sheet.sheet_view.showGridLines = False
for col, width in zip("ABCDEFGHI", (2.83203125, 12, 39, 22, 24, 15, 39, 17, 28)):
    sheet.column_dimensions[col].width = width
sheet["B2"] = "宠速星商品首图审核"
sheet["B3"] = sheet.title
sheet["C3"] = f"{len(rows)} 个规格待审（美团商品快照 {data['date']}）。选「挂这张」会挂整组展示图，留空不挂图。"
sheet.row_dimensions[2].height = 26
sheet.row_dimensions[3].height = 22
sheet.row_dimensions[5].height = 22
sheet.append([])  # Empty row 4.
sheet.append([None, *data["headers"]])
for i, row in enumerate(rows, 6):
    sheet.append([None, row["code"], row["name"], row["spec"], None, None,
                  row["reason"], row["id"], row["token"]])
    sheet.row_dimensions[i].height = 112
    pic = Image(BytesIO(b64decode(row["thumbnail"].split(",", 1)[1])))
    scale = 127 / max(pic.width, pic.height)
    pic.width, pic.height = round(pic.width * scale), round(pic.height * scale)
    sheet.add_image(pic, f"E{i}")
for line in sheet.iter_rows(min_row=2, min_col=2, max_col=9):
    for cell in line:
        i, j = cell.row, cell.column
        if cell.data_type == "f":
            raise ValueError("审核数据不可包含公式")
        editable = i >= 6 and j == 6
        cell.font = Font(name="Helvetica Neue", size=14 if i == 2 else 10,
                         bold=i in (2, 5) or editable, color="00549F" if editable else "202B33")
        center = i == 5 or (i >= 6 and j in (2, 5, 6))
        cell.alignment = Alignment(horizontal="center" if center else "left",
                                   vertical="center", wrap_text=i >= 6)
        if editable or i == 5:
            cell.fill = PatternFill("solid", fgColor="FFF2CE" if editable else "EEEDEA")
        if i == 2:
            cell.border = Border(bottom=Side(style="thin", color="ADAAA2"))
dv = DataValidation(type="list", formula1='"' + ",".join(data["choices"]) + '"', allow_blank=True)
dv.showErrorMessage = True
dv.error = "请选择下拉菜单中的一项，或留空。"
sheet.add_data_validation(dv)
dv.add(f"F6:F{len(rows)+5}")
with (PREVIEW / "宠速星商品图集审核-20261212.xlsx").open("xb") as target:
    book.save(target)
print(len(rows))

