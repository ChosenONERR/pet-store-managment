import unittest
from pathlib import Path

from prepare_gallery_batch import prepare_batch


class PrepareGalleryBatchTests(unittest.TestCase):
    def setUp(self):
        self.a = {"id": "51187300813", "code": "1054", "name": "猫砂", "spec": "2.5kg", "shelf": 1, "inStock": True}
        self.b = {**self.a, "id": "51186993267", "name": "犬粮", "inStock": False}
        self.snapshot = {"products": [self.a, self.b]}
        self.seed = {"version": 2, "products": []}
        self.prior = {"results": [{**self.a, "event": "ok", "images": [{"primary": True}]}]}

    def test_prior_preview_without_files_is_not_a_candidate_or_reused_by_code(self):
        ids = [self.a["id"], self.b["id"]]
        manifest, rows = prepare_batch(self.snapshot, {"ids": ids}, self.seed, self.prior, Path("."))
        self.assertEqual([r["status"] for r in rows], ["已见预览，待保存", "待核对图源"])
        self.assertTrue(all("重码不同商品" in r["notes"] for r in rows))
        self.assertTrue(all(item["images"] is None for item in manifest["products"]))
        _, deferred = prepare_batch(self.snapshot, {"ids": ids, "deferred": [ids[0]]}, self.seed, self.prior, Path("."))
        self.assertEqual(deferred[0]["status"], "本轮暂缓")

    def test_reject_duplicate_ids_and_stale_evidence(self):
        sku = self.a["id"]
        with self.assertRaisesRegex(ValueError, "不重复"):
            prepare_batch(self.snapshot, {"ids": [sku, sku]}, self.seed, self.prior, Path("."))
        with self.assertRaisesRegex(ValueError, "规格已变"):
            prepare_batch(self.snapshot, {"ids": [sku]},
                          {"products": [{**self.a, "spec": "10kg", "images": None}]}, self.prior, Path("."))

    def test_refresh_isolates_code_change_without_reusing_the_old_image_or_blocking_others(self):
        selection = {"ids": [self.a["id"], self.b["id"]]}
        old_manifest = {"products": [{**self.a, "images": ["old.jpg"], "reason": "旧图"},
                                     {**self.b, "images": None, "reason": "待核对"}]}
        changed = {**self.a, "code": "6023", "shelf": 6}
        manifest, rows = prepare_batch({"products": [changed, self.b]}, selection, old_manifest, self.prior,
                                       Path("."), refresh=True)
        self.assertEqual([row["status"] for row in rows], ["资料变更待复核", "待核对图源"])
        self.assertEqual(manifest["products"][0]["code"], "6023")
        self.assertIsNone(manifest["products"][0]["images"])
        self.assertIn("KW1054 → KW6023", rows[0]["notes"])
        self.assertEqual(rows[0]["historic_count"], 0)

    def test_refresh_excludes_absent_spec_and_drops_stale_proposed_source(self):
        old_manifest = {"products": [{**self.a, "images": ["source.jpg"], "source": self.b, "reason": "共用图"},
                                     {**self.b, "images": None, "reason": "待核对"}]}
        manifest, rows = prepare_batch({"products": [self.a]}, {"ids": [self.a["id"], self.b["id"]]},
                                       old_manifest, self.prior, Path("."), refresh=True)
        self.assertEqual([row["status"] for row in rows], ["资料变更待复核", "本批不送审"])
        self.assertEqual(len(manifest["products"]), 1)
        self.assertIsNone(manifest["products"][0]["images"])
        self.assertNotIn("source", manifest["products"][0])


if __name__ == "__main__":
    unittest.main()
