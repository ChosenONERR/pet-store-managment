"""Offline tests for shop list, identity and gallery delivery."""
from unittest import TestCase, main
from unittest.mock import patch
from pathlib import Path
import json
from types import SimpleNamespace
from tempfile import TemporaryDirectory

import read_meituan_gallery as reader
from test_meituan_gallery_cache import A, B, DATE, picture
from gallery_delta import identity
import gallery_delta
import sync_gallery
import shared_gallery
import meituan_snapshot_check as snapshot
from audit_catalog_exports import Spec


def product(i):
    return dict(id=i, name="猫窝", cover=A, images=[A, B] + [""] * 8,
                specs=[dict(id=i, spec="小", code="KW6001")])


class ReaderTest(TestCase):
    def setUp(self):
        self.row = identity(dict(id="1", code="6001", name="猫窝", spec="小"))

    def test_live_values_unknown_is_not_no_discount_or_zero_stock(self):
        spec = Spec(1, "KW6001", 20, "无", 0, "售卖中", 5, "")
        live = dict(stock=0, price=20, unit="份", minimum=5, discount=-1)
        compare = lambda: snapshot.compare_values({"1": spec}, {"1": (None, live)})
        self.assertEqual(compare()["affected"], 0)
        live.update(stock=None, discount=None, minimum=0, unit="盒")
        self.assertEqual(compare(), dict(affected=1, differences={},
            unknown=dict(stock=1, discount=1, price=1, minimum=1)))
        live.update(stock=1, discount=9.85, price=19, unit="份", minimum=10)
        self.assertEqual(compare(), dict(affected=1, unknown={},
            differences=dict(stock=1, discount=1, price=1, minimum=1)))
        with self.assertRaises(ValueError):
            snapshot.compare_values({"1": spec}, {"2": (None, live)})

    def test_live_comparison_binds_file_parent_and_saved_candidate(self):
        day, digest = "2026-12-13", "a" * 64
        marker = dict(sha256=digest, page_products=1, dialog_products=1)
        run = dict(date=day, inventory_sync=dict(exported_rows=1, catalog_evidence=marker))
        audit = SimpleNamespace(specs={"1": Spec(1, "KW6001", 20, 9.85, 0, "售卖中", 5, "")})
        live = {"1": (None, dict(stock=0, price=20, unit="份", minimum=5, discount=9.85))}
        row = dict(skuId="1", quantity=0, paths=["用品"])
        block = dict(skuParents={"1": "b"*64}, paths={"1": ["用品"]})
        view = dict(snapshot=dict(date=day), sourceRows=[row.copy()], skuParents=block["skuParents"].copy())
        summary = dict(day=day, sha256=digest, historyMatched=True, submissionMatched=False, published=False,
                       status="review", specs=1, products=1, candidateHash="c"*64)
        path = self.enterContext(patch.object(snapshot, "local_file")).return_value
        path.read_bytes.return_value = json.dumps(summary).encode()
        path.stat.return_value.st_size = 100
        pin = self.enterContext(patch.object(snapshot, "pinned"))
        self.enterContext(patch.object(snapshot, "shared_input", return_value=(marker, None, None)))
        def compare():
            pin.return_value = json.dumps(view).encode()
            return snapshot.compare_snapshot(day, json.dumps(run).encode(),
                (audit, None, {"1": row}), block, live, 1)
        self.assertEqual(compare()["status"], "compared")
        self.assertNotIn("scopeConfirmed", compare())
        block["paths"]["1"] = ["玩具"]
        self.assertEqual(compare()["categories"], 1)
        block["skuParents"]["1"] = "d"*64
        self.assertEqual(compare(), {"status": "parents", "moved": 1})
        run["inventory_sync"]["catalog_evidence"] = dict(marker, sha256="e"*64)
        self.assertEqual(compare(), {"status": "binding"})

    @patch.object(reader, "sleep")
    def test_price_scan_survives_thumbnail_preview(self, _):
        item = dict(product(1), images=[A, "", B] + [""] * 7)
        item["specs"][0].update(stock=0, discount=-1)
        page = dict(page=1, total=1, rows=[item])
        answers = iter([page, True, True, [A, B], [A, B], True, True, page])
        scripts = []
        def evaluate(script):
            scripts.append(script)
            return next(answers)
        reader.collect(evaluate, preview_ids={"1"}, check_offers=True)
        self.assertIn("const checkOffers=true;", scripts[0])
        self.assertEqual(scripts[0], scripts[-1])

    def test_night_delta_keeps_whole_group_on_failure_and_rechecks_same_address(self):
        temp = Path(self.enterContext(TemporaryDirectory())).resolve()
        for module in (reader, gallery_delta, sync_gallery, shared_gallery):
            self.enterContext(patch.object(module, "PREVIEW", temp))
        for module in (reader, sync_gallery):
            self.enterContext(patch.object(module, "baseline", return_value={"products": {}}))
        def get(url, since):
            if since:
                return 304, "", "", b""
            return 200, "image/jpeg", DATE, picture("red" if "p0." in url else "blue")
        def run(links, old, day="2026-12-13", fetch=get, parent="parent", online=True):
            return shared_gallery.sync_photos(dict(date=day, products=[self.row]), [day, "a"*64],
                {"1": parent}, {"1": ("猫窝", "小", "KW6001")}, {"1": links}, old, online=online, get=fetch)
        first, info = run([A, B], {})
        self.assertEqual((info["refreshed"], info["requests"]), (1, 2))
        same, info = run([A, B], first, fetch=lambda *_: self.fail())
        self.assertEqual((same, info["requests"]), (first, 0))
        swapped, info = run([B, A], first)
        self.assertEqual((info["notModified"], info["bodyBytes"]), (2, 0))
        self.assertEqual(swapped["1"][3]["images"], first["1"][3]["images"][::-1])
        new, info = run([B, A], swapped, "2026-12-14",
                        lambda *_: (200, "image/jpeg", DATE, picture("green")))
        self.assertNotEqual(new["1"][3]["images"], swapped["1"][3]["images"])
        failed, info = run([A, B], swapped, fetch=lambda *_: (500, "", "", b""))
        self.assertEqual((failed, info["retry"]), (swapped, 1))
        self.assertEqual(run(None, swapped)[0], swapped)
        self.assertEqual(run(None, swapped, parent="different")[0], {})
        self.assertEqual(run([A, B], swapped, online=False)[0], swapped)
        cleared, info = run([], swapped)
        self.assertIsNone(cleared["1"][3])
        self.assertEqual(info["removed"], 1)

    def test_night_limits_and_duplicate_resources(self):
        rows = [dict(self.row, id=str(i)) for i in range(45)]
        day = "2026-12-13"
        args = (dict(date=day, products=rows), [day, "d"*64],
                {p["id"]: "parent" for p in rows}, {p["id"]: ("", "", "kw6001") for p in rows},
                {p["id"]: [A] for p in rows})
        with patch.object(shared_gallery, "cache_batch", return_value={"batch": "stub", "notModified": 0}) as save, \
                patch.object(shared_gallery, "gallery_updates", return_value=({}, {})):
            _, stats = shared_gallery.sync_photos(*args, {}, online=True)
            self.assertEqual(len(save.call_args.args[0]), 40)
            self.assertEqual(stats["retry"], 45)
            cache = {p["id"]: [shared_gallery.owner(p, args[2], args[3]), shared_gallery.order([A]),
                               "2026-12-12", "base"] for p in rows}
            _, stats = shared_gallery.sync_photos(*args, cache, online=True)
            self.assertEqual(len(save.call_args.args[0]), 5)
            self.assertEqual(stats["changed"], 0)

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
        empty = dict(item, cover="", images=[""] * 10)
        self.assertIsNone(reader.match(self.row, empty, spec))
        self.assertEqual(reader.match(self.row, dict(empty, emptyGallery=True), spec), [])
        self.assertIsNone(reader.match(self.row, dict(empty, emptyGallery=True), dict(spec, code="other")))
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
        partial = [True, True, [A], [A], [A, B], [A, B], True, True, after]
        self.assertEqual(reader.preview_order(iter_responses(partial), 1, item), [A, B])
        timeout = [True, True] + [[A]] * 24 + [True, True, after]
        self.assertIsNone(reader.preview_order(iter_responses(timeout), 1, item))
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
