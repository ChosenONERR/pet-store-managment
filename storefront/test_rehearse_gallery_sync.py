from pathlib import Path
import unittest
from unittest.mock import patch

from rehearse_gallery_sync import carry_approved, load_one


class GallerySyncTests(unittest.TestCase):
    def setUp(self):
        self.row = {"id": "sku-a", "code": "2099", "name": "狗条", "spec": "单支",
                    "minimum": 1, "groupId": "dog-treat", "price": 1, "inStock": True}
        self.shared = {**self.row, "id": "sku-b", "spec": "十支", "minimum": 10, "price": None}
        self.old = {p["id"]: p for p in (self.row, self.shared)}
        self.photo = {"source": "sku-a", "photo": "thumbnail", "gallery": ["first", "second"]}
        self.approved = {"sku-a": self.photo, "sku-b": self.photo}

    def test_price_stock_and_reordering_do_not_change_approved_images(self):
        new = {"sku-b": self.shared, "sku-a": {**self.row, "price": 1.8, "inStock": False}}
        gallery, outcomes = carry_approved(self.old, new, self.approved)
        self.assertEqual(gallery, {sku: {"photo": "thumbnail", "gallery": ["first", "second"]} for sku in self.old})
        self.assertEqual(outcomes, {"sku-a": "carried", "sku-b": "carried"})

    def test_spec_size_or_tier_changes_block_the_source_and_any_reuse(self):
        for changes in ({"code": "3072"}, {"spec": "大包装"}, {"minimum": 2}, {"groupId": None}):
            with self.subTest(changes=changes):
                new = {"sku-a": {**self.row, **changes}, "sku-b": self.shared}
                gallery, outcomes = carry_approved(self.old, new, self.approved)
                self.assertEqual(gallery, {})
                self.assertEqual(outcomes, {"sku-a": "target-changed", "sku-b": "shared-source-changed"})

    def test_reused_code_does_not_attach_photo_to_the_replacement_sku(self):
        new = {"sku-new": {**self.row, "id": "sku-new"}, "sku-b": self.shared}
        gallery, outcomes = carry_approved(self.old, new, self.approved)
        self.assertNotIn("sku-new", gallery)
        self.assertEqual(outcomes, {"sku-a": "not-in-candidate", "sku-b": "shared-source-changed"})

    @patch("rehearse_gallery_sync.review_rows")
    def test_source_and_image_token_and_saved_bytes_must_still_agree(self, review):
        save = {"photo": "thumbnail", "gallery": ["first", "second"]}
        source = {**self.shared, "source": self.row}
        review.return_value = [{"thumbnail": "thumbnail", "gallery": ["first", "second"], "token": "pinned"}]
        self.assertEqual(load_one(save, {}, source, "pinned", Path(".")), self.photo)
        self.assertIsNone(load_one(save, {}, source, "changed-source", Path(".")))
        self.assertIsNone(load_one({**save, "gallery": ["second", "first"]}, {}, source, "pinned", Path(".")))
        review.side_effect = OSError("missing original image")
        self.assertIsNone(load_one(save, {}, source, "pinned", Path(".")))

    def test_missing_evidence_only_blocks_affected_item(self):
        gallery, status = carry_approved(self.old, self.old, {"sku-a": None, "sku-b": self.photo})
        self.assertIn("sku-b", gallery)
        self.assertNotIn("sku-a", gallery)
        self.assertEqual(status["sku-a"], "gallery-evidence-changed")


if __name__ == "__main__":
    unittest.main()
