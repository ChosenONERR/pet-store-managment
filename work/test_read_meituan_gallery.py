"""Offline tests for shop list, identity and gallery delivery."""
from unittest import TestCase, main
from unittest.mock import patch

import read_meituan_gallery as reader
from test_meituan_gallery_cache import A, B, DATE, picture
from gallery_delta import identity


def product(i):
    return dict(id=i, name="猫窝", cover=A, images=[A, B] + [""] * 8,
                specs=[dict(id=i, spec="小", code="KW6001")])


class ReaderTest(TestCase):
    def setUp(self):
        self.row = identity(dict(id="1", code="6001", name="猫窝", spec="小"))

    def test_multi_page_and_inconsistent_scope(self):
        pages = [dict(page=1, total=51, rows=[product(i) for i in range(1, 51)]),
                 True, dict(page=2, total=51, rows=[product(51)])]
        with patch.object(reader, "sleep"):
            items, total, page = reader.collect(iter_responses(pages))
            self.assertEqual((len(items), total, page), (51, 51, 2))
            with self.assertRaises(ValueError):
                reader.collect(iter_responses([*pages[:2], dict(pages[2], total=50)]))
            pages[2]["rows"][0]["specs"][0]["id"] = 1
            with self.assertRaises(ValueError):
                reader.collect(iter_responses(pages))

    def test_reused_code_and_gaps(self):
        item = product(1)
        spec = item["specs"][0]
        self.assertEqual(reader.match(self.row, item, spec), [A, B])
        for different in (dict(spec, id=2), dict(spec, spec="大"), dict(spec, code=None)):
            self.assertIsNone(reader.match(self.row, item, different))
        for invalid in (dict(cover=B), dict(images=[A, "", B]+[""]*7),
                        dict(images=[""]*10), dict(images=[A, B]), dict(name="新商品")):
            self.assertIsNone(reader.match(self.row, item | invalid, spec))

    def test_in_batch_dedup_and_cross_run_revalidation(self):
        blobs = {}
        def get(url, since):
            if since:
                return 304, "", "", b""
            return 200, "image/jpeg", DATE, picture("red" if "p0." in url else "blue")

        initial = reader.read_gallery([A, B], {}, blobs.get, blobs.__setitem__, get=get)
        repeat = reader.read_gallery([B, A], {}, blobs.get, blobs.__setitem__,
                                     checked=initial["index"], get=lambda *_: self.fail())
        self.assertEqual(repeat["versions"], initial["versions"][::-1])
        checked = reader.read_gallery([A, B], initial["index"], blobs.get, blobs.__setitem__, get=get)
        self.assertEqual((checked["notModified"], checked["bodyBytes"]), (2, 0))
        self.assertEqual(checked["versions"], initial["versions"])

    def test_preview_can_only_confirm_exact_unusual_layout(self):
        item = product(1)
        spec = item["specs"][0]
        for images in ([A, "", B] + [""] * 7, [A, B] + [""] * 7):
            unusual = dict(item, images=images)
            preview = [url.replace("https:", "http:") for url in (A, B)]
            verified = dict(unusual, preview=preview)
            self.assertEqual(reader.match(self.row, verified, spec), [A, B])
            self.assertIsNone(reader.match(self.row, dict(verified, cover=B), spec))
            self.assertIsNone(reader.match(self.row, verified, dict(spec, code="KW6002")))
            for invalid in (None, [], [A], [B, A], [A, B, B], [A, "https://other.invalid/a.jpg"]):
                self.assertIsNone(reader.match(self.row, dict(unusual, preview=invalid), spec))
        self.assertIsNone(reader.match(self.row, dict(item, images=[A, B], preview=[A, B]), spec))

    @patch.object(reader, "sleep")
    def test_preview_needs_stable_order_and_closed_window(self, _):
        item = product(1)
        after = dict(page=1, rows=[item])
        stable = [True, True, None, [B, A], [A, B], [A, B]]
        preview = lambda tail: reader.preview_order(iter_responses(stable + tail), 1, item)
        self.assertEqual(preview([True, False, True, after]), [A, B])
        self.assertIsNone(preview(["absent", True, after]))
        with self.assertRaises(ValueError):
            preview([False])
        with self.assertRaises(ValueError):
            preview([True] + [False] * 10)
        with self.assertRaises(ValueError):
            preview([True, True, dict(page=1, rows=[dict(item, name="另一商品")])])

    def test_unmapped_shelf_requires_independent_raw_code(self):
        item = product(1)
        blank = dict(self.row, code=None)
        for raw in ("", "store-X", "kw12345"):
            spec = {"id": 1, "spec": "小"}
            if raw:
                spec["code"] = raw
            row = dict(blank, _sourceCode=raw)
            self.assertEqual(reader.match(row, item, spec), [A, B])
            self.assertIsNone(reader.match(blank, item, spec))
            self.assertIsNone(reader.match(row, item, dict(spec, code="changed")))
            self.assertIsNone(reader.match(row, item, dict(spec, id=2)))
            self.assertIsNone(reader.match(row, item, dict(spec, spec="大")))
            self.assertIsNone(reader.match(row, dict(item, name="其他"), spec))

    def test_changed_code_does_not_override_existing_sku(self):
        item = product(1)
        reasons = reader.Counter()
        self.assertIsNone(reader.match(self.row, item, dict(item["specs"][0], code="kw6002"), reasons))
        self.assertEqual(reasons["codeChanged"], 1)

    def test_malformed_cache_name(self):
        with self.assertRaises(ValueError):
            reader.cache_batch({"1": self.row}, {}, "../bad")

    def test_all_specs_and_multiple_category_paths(self):
        tree = [[10, "福利", []], [20, "用品", [[21, "猫窝"]]], [30, "出行", [[31, "猫窝"]]]]
        item = dict(product(1), tags=[[10, "福利", 1, 0, 1], [21, "猫窝", 2, 20, 1]], tagCount=2)
        items = {"1": (item, item["specs"][0])}
        rows = {"1": dict(self.row, paths=["用品>猫窝", "福利"])}
        ids = {"1": ("猫窝", "小", "KW6001")}
        check = lambda: reader.compare_list(ids, rows, rows, items, tree)
        self.assertTrue(check()["complete"])
        self.assertEqual(check()["categories"], {"same": 1})
        block = {}
        unclassified = {"1": dict(self.row, paths=None)}
        reader.compare_list(ids, unclassified, rows, items, tree, categories=block)
        self.assertEqual(block["paths"], {"1": ["福利", "用品>猫窝"]})
        self.assertEqual(block["tree"][2], ["出行", ["猫窝"]])
        self.assertRegex(block["skuParents"]["1"], r"^[a-f0-9]{64}$")
        item["id"] = True
        self.assertEqual(check()["mismatched"], {"parent": 1})
        item["id"] = 1
        conflict = {"1": dict(self.row, paths=["出行>猫窝"])}
        rejected = {}
        result = reader.compare_list(ids, conflict, rows, items, tree, categories=rejected)
        self.assertFalse(result["complete"])
        self.assertEqual(result["categories"], {"exportConflict": 1})
        self.assertEqual(rejected, {})
        item["tags"][1][3] = 30
        self.assertFalse(check()["complete"])
        item["tags"][1][3] = 20
        ids["1"] = ("猫窝", "小", "KW6002")
        self.assertEqual(check()["mismatched"], {"code": 1})
        ids["2"] = ids.pop("1")
        self.assertEqual((check()["onlyInFile"], check()["onlyInList"]), (1, 1))
        self.assertFalse(check()["complete"])

    def test_tree_change_during_scan(self):
        pages = [dict(page=1, total=51, rows=[product(i) for i in range(1, 51)], tree=[[1, "猫粮", []]]),
                 True, dict(page=2, total=51, rows=[product(51)], tree=[[1, "狗粮", []]])]
        with patch.object(reader, "sleep"), self.assertRaisesRegex(ValueError, "分类树"):
            reader.collect(iter_responses(pages), categories=[])


def iter_responses(values):
    it = iter(values)
    return lambda script: next(it)


if __name__ == "__main__":
    main()
