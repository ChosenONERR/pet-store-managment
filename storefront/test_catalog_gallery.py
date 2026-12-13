from base64 import b64decode
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import TestCase, main

from PIL import Image

from catalog_gallery import build_photo_pilot


def decode_image(uri):
    return Image.open(BytesIO(b64decode(uri.split(",", 1)[1])))


class GalleryPilotTests(TestCase):
    def setUp(self):
        self.temp = TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.directory = Path(self.temp.name).resolve()
        Image.new("RGB", (600, 320), (235, 30, 25)).save(self.directory / "cover.jpg")
        Image.new("RGB", (340, 580), (20, 40, 230)).save(self.directory / "side.jpg")
        self.snapshot = {"version": 1, "date": "2026-12-01", "products": [
            {"id": "111", "code": "5001", "spec": "小号"},
            {"id": "222", "code": "5001", "spec": "大号"},
            {"id": "333", "code": "5002", "spec": "5个装", "singleAlternativeId": "111"},
        ]}
        self.item = {**self.snapshot["products"][0], "images": ["cover.jpg", "side.jpg"]}

    def build(self, *items):
        return build_photo_pilot(self.snapshot, {"version": 1, "products": list(items)}, self.directory)

    def test_uses_cover_in_list_and_preserves_gallery_order(self):
        result, stats = self.build(self.item)
        product = result["products"][0]
        self.assertEqual(stats, {"matched": 1, "photos": 2})
        with decode_image(product["photo"]) as cover, decode_image(product["gallery"][1]) as side:
            self.assertEqual(max(cover.size), 240)
            self.assertGreater(cover.getpixel((30, 30))[0], 200)
            self.assertGreater(side.getpixel((30, 30))[2], 200)
        self.assertNotIn("gallery", result["products"][1])
        self.assertNotIn("photo", self.snapshot["products"][0])

    def test_rejects_mismatched_identity_or_hidden_bulk(self):
        for item in (
            {**self.item, "id": "222"},
            {**self.item, "id": "999"},
            {**self.item, "code": "6001"},
            {**self.item, **self.snapshot["products"][2]},
        ):
            with self.subTest(item=item), self.assertRaises(ValueError):
                self.build(item)
        with self.assertRaises(ValueError):
            self.build(self.item, self.item)

    def test_local_images_only(self):
        for name in ["../cover.jpg", "child/cover.jpg", "https://example.test/photo.jpg"]:
            with self.subTest(name=name), self.assertRaises(ValueError):
                self.build({**self.item, "images": [name]})

    def test_duplicate_image_keeps_first_appearance(self):
        result, stats = self.build({**self.item, "images": ["cover.jpg", "cover.jpg", "side.jpg"]})
        self.assertEqual(len(result["products"][0]["gallery"]), 2)
        self.assertEqual(stats["photos"], 2)


if __name__ == "__main__":
    main()
