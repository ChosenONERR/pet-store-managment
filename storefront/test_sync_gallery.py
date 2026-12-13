import json
from pathlib import Path
import sys
from unittest import TestCase
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent / "v2"))
import sync_gallery as gallery

BATCH = "gallery_fetch-12345678"
BINDING = ["2026-12-13", "b" * 64]


class GallerySyncTests(TestCase):
    def setUp(self):
        self.row = {"id": "80000000001", "name": "猫粮", "spec": "1kg", "code": "1001"}
        self.sku = self.row["id"]
        self.versions = ["1" * 64, "2" * 64]
        self.base = {"products": {self.sku: gallery.identity(self.row)},
                     "approved": {self.sku: {"images": self.versions}}}
        self.entry = dict(self.row)
        self.raw = json.dumps({"binding": BINDING}).encode()
        self.enterContext(patch.object(gallery, "baseline", return_value=self.base))
        self.enterContext(patch.object(gallery, "manifest", side_effect=lambda _: (self.raw, [self.entry])))
        self.enterContext(patch.object(gallery, "digest", side_effect=lambda _, name: name[:-4]))

    def complete(self, hashes, display):
        self.entry.update(complete=True, versions=hashes, images=[h + ".img" for h in hashes], display=display)
        self.entry["displayDigest"] = gallery.display_digest(BINDING, self.entry)

    def load(self, batches=(BATCH,)):
        return gallery.gallery_updates({"products": [self.row]}, BINDING, batches)

    def test_reorder_and_reuse(self):
        rendered = {h: (str(i + 3) * 64, str(i + 5) * 64) for i, h in enumerate(self.versions)}
        prepare = lambda order: gallery.prepare_display(None, self.row, order, self.base, rendered)
        self.complete(self.versions, prepare(self.versions))
        self.assertEqual(self.load()[0][self.sku], "base")
        reverse = self.versions[::-1]
        self.complete(reverse, prepare(reverse))
        self.assertEqual(self.load()[0][self.sku], {"batch": BATCH, "thumb": "4" * 64,
                                                    "images": ["6" * 64, "5" * 64]})
        self.entry["display"]["images"].reverse()
        self.assertRaises(ValueError, self.load)

    def test_failed_read_is_not_a_removal(self):
        self.entry.update(complete=False, images=None)
        updates, stats = self.load()
        self.assertEqual((updates, stats["retry"]), ({}, 1))
        self.complete([], None)
        self.assertEqual(self.load()[0], {self.sku: None})

    def test_shared_image_renders_once_without_losing_positions(self):
        versions = [self.versions[0]] * 2
        with patch.object(gallery, "read_images", return_value=("thumb", ["image"])) as read, \
                patch.object(gallery, "store_webp", side_effect=["4" * 64, "6" * 64]):
            self.complete(versions, gallery.prepare_display(None, self.row, versions, self.base, {}))
            read.assert_called_once()
        self.assertEqual(self.load()[0][self.sku]["images"], ["6" * 64] * 2)

    def test_wrong_receipt_duplicate_and_wrong_product(self):
        self.complete(self.versions, "base")
        self.assertRaises(ValueError, self.load, ["../bad"])
        self.assertRaises(ValueError, self.load, [BATCH, BATCH])
        self.entry["spec"] = "2kg"
        self.assertRaises(ValueError, self.load)
        self.entry.update(self.row)
        for binding in (None, [BINDING[0], "d" * 64], ["2026-12-14", BINDING[1]]):
            self.raw = json.dumps({"binding": binding}).encode()
            self.assertRaises(ValueError, self.load)

    def test_categories_bound_to_export_and_checked_before_merge(self):
        self.complete(self.versions, "base")
        block = {"tree": [["主粮", []]], "paths": {self.sku: ["主粮"]},
                 "skuParents": {self.sku: "a" * 64}}
        data = dict(binding=BINDING, categories=block, categoryDigest=gallery.category_digest(BINDING, block))
        self.raw = json.dumps(data).encode()
        output = {}
        load = lambda: gallery.gallery_updates({"products": [self.row]}, BINDING, [BATCH], category_block=output)
        load()
        self.assertEqual(output, block)
        self.assertRaises(ValueError, load)
        output.clear()
        block["skuParents"][self.sku] = "b" * 64
        self.raw = json.dumps(data).encode()
        self.assertRaises(ValueError, load)
        block["skuParents"][self.sku] = "a" * 64
        block["paths"][self.sku] = ["其他"]
        self.raw = json.dumps(data).encode()
        self.assertRaises(ValueError, load)

