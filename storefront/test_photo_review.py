import unittest
from pathlib import Path
from unittest.mock import patch

from photo_review import apply_rows, review_rows


class PhotoReviewTests(unittest.TestCase):
    def setUp(self):
        self.snapshot = {"products": [{"id": "51187300813"}, {"id": "51186993267"}]}
        self.candidates = [
            {"id": "51187300813", "code": "1054", "name": "猫砂", "spec": "2.5kg",
             "token": "hash-a", "thumbnail": "one-preview", "gallery": ["first", "second", "third"]},
            {"id": "51186993267", "code": "3060", "name": "毛绒球", "spec": "10个",
             "token": "hash-b", "thumbnail": None, "gallery": []},
        ]

    def decision(self, row, choice, token=None):
        return row["code"], row["name"], row["spec"], None, choice, None, row["id"], token or row["token"]

    def test_approval_attaches_gallery_in_order_only_to_approved_sku(self):
        rows = [self.decision(self.candidates[0], "挂这张"), self.decision(self.candidates[1], "换图")]
        result, counts = apply_rows(self.snapshot, self.candidates, rows)
        self.assertEqual(result["products"][0]["photo"], "one-preview")
        self.assertEqual(result["products"][0]["gallery"], ["first", "second", "third"])
        self.assertNotIn("photo", result["products"][1])
        self.assertNotIn("photo", self.snapshot["products"][0])
        self.assertEqual(counts, {"挂这张": 1, "不挂": 0, "换图": 1})
        for decision in ("不挂", "换图", None):
            result, _ = apply_rows(self.snapshot, self.candidates, [self.decision(self.candidates[0], decision)])
            self.assertNotIn("photo", result["products"][0])

    def test_stale_approval_no_candidate_or_duplicate_rejected(self):
        approval = self.decision(self.candidates[0], "挂这张")
        for rows, message in [
            ([self.decision(self.candidates[0], "挂这张", "old")], "已变化"),
            ([self.decision(self.candidates[1], "挂这张")], "尚无候选图"),
            ([approval, approval], "重复"),
        ]:
            with self.subTest(message=message), self.assertRaisesRegex(ValueError, message):
                apply_rows(self.snapshot, self.candidates, rows)

    @patch("photo_review.read_images")
    def test_shared_source_is_explicit_and_approval_expires_when_gallery_changes(self, read_images):
        target = {"id": "51186993267", "code": "3060", "name": "逗猫玩具", "spec": "毛绒球10个"}
        source = {"id": "51186993268", "code": "3054", "name": "逗猫玩具", "spec": "毛绒球20个+发射枪"}
        snapshot = {"products": [target, source]}
        entry = {**target, "source": source, "images": ["main.jpg", "two.jpg"], "reason": "10 个球不含枪。"}
        manifest = {"version": 2, "products": [entry]}
        directory = Path(".")
        read_images.return_value = ("small-first", ["first", "second"])
        candidates = review_rows(snapshot, manifest, directory)
        self.assertIn("拟共用 KW3054", candidates[0]["reason"])
        approved = self.decision(candidates[0], "挂这张")
        updated, _ = apply_rows(snapshot, candidates, [approved])
        self.assertEqual(updated["products"][0]["gallery"], ["first", "second"])
        self.assertEqual(updated["products"][1], source)
        read_images.return_value = ("small-first", ["first", "changed-second"])
        changed = review_rows(snapshot, manifest, directory)
        with self.assertRaisesRegex(ValueError, "图集已变化"):
            apply_rows(snapshot, changed, [approved])
        with self.assertRaisesRegex(ValueError, "图片来源规格.*已变"):
            review_rows({"products": [target, {**source, "spec": "另一个规格"}]}, manifest, directory)


if __name__ == "__main__":
    unittest.main()
