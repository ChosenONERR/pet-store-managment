import base64
from io import BytesIO
import unittest
from zipfile import ZipFile

from PIL import Image

from product_photos import confident_match, image_entries, thumbnail


class PhotoTests(unittest.TestCase):
    def test_reject_conflicting_specs_and_unrelated_title(self):
        product = {"name": "【宠物尿垫】宠物尿垫加厚防漏成幼猫狗", "spec": "60×45cm 50片"}
        self.assertTrue(confident_match(product, "宠物尿垫加厚防漏成幼猫狗", "60*45cm 50片"))
        self.assertFalse(confident_match(product, "宠物尿垫加厚防漏成幼猫狗", "90*60cm 50片"))
        self.assertFalse(confident_match(product, "白色宠物拾便袋", "60*45cm 50片"))
        food = {"name": "鲜朗全价禽肉低温烘焙猫粮", "spec": "2kg"}
        self.assertFalse(confident_match(food, food["name"], "400克"))
        self.assertTrue(confident_match(food, food["name"], "2000克"))
        toy = {"name": "宠物逗猫球带铃铛", "spec": "粉色"}
        self.assertFalse(confident_match(toy, toy["name"], "蓝色"))

    def test_embedded_image_is_sized_and_external_target_is_ignored(self):
        pic = BytesIO()
        Image.new("RGB", (600, 300), (235, 185, 0)).save(pic, "PNG")
        with ZipFile(BytesIO(), "w") as archive:
            archive.writestr("xl/_rels/cellimages.xml.rels", """<Relationships>
              <Relationship Id="rId1" Target="media/a.png"/>
              <Relationship Id="rId2" TargetMode="External" Target="https://example.org/a.png"/>
            </Relationships>""")
            archive.writestr("xl/cellimages.xml", """<cellImages xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
              <pic><cNvPr name="ID_A"/><blip r:embed="rId1"/></pic>
              <pic><cNvPr name="ID_B"/><blip r:embed="rId2"/></pic>
            </cellImages>""")
            archive.writestr("xl/media/a.png", pic.getvalue())
            self.assertEqual(image_entries(archive), {"ID_A": "xl/media/a.png"})
            data = thumbnail(archive, "xl/media/a.png")
            self.assertTrue(data.startswith("data:image/webp;base64,"))
            with Image.open(BytesIO(base64.b64decode(data.split(",", 1)[1]))) as image:
                self.assertEqual(image.size, (240, 120))


if __name__ == "__main__":
    unittest.main()
