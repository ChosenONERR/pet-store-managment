from copy import deepcopy
import io
import json
from pathlib import Path
import unittest
from unittest.mock import patch

from gallery_delta import changes, identity, local_file, PREVIEW, record, mirror, resolve_assets, write_view
from gallery_delta import download_plan, scan


class GalleryDeltaTest(unittest.TestCase):
    def setUp(self):
        self.rows = {sku: identity(dict(id=sku, code="2089", name=sku, spec="盒")) for sku in ("cat", "dog")}
        self.observed = {sku: record(self.rows, p, ["a", "b", "c"]) for sku, p in self.rows.items()}
        self.old = deepcopy(dict(products=self.rows, approved=self.observed))

    def tasks(self):
        return changes(self.old, self.rows, self.observed)[1]

    def test_only_identity_matters_not_price_or_stock(self):
        self.rows["cat"] = identity(dict(self.rows["cat"], price=2, inStock=False))
        self.assertEqual(self.tasks(), [])
        self.rows["new"] = dict(self.rows["cat"], id="new")
        self.assertEqual(self.tasks()[0]["action"], "待补查")
        self.observed["new"] = {"source": "new", "images": ["x"]}
        self.assertEqual(self.tasks()[0]["reason"], "新增规格")
        self.assertEqual(self.tasks()[0]["action"], "自动同步")
        self.rows["dog"]["spec"] = "袋"
        self.assertEqual(self.tasks()[0]["reason"], "规格身份变化")

    def test_order_and_missing_are_distinct(self):
        for images, reason in [(["x", "b", "c"], "首图变化"), (["a", "c", "b"], "图序变化"),
                              (["a", "b"], "图集增删或替换"), (["a", "b", "d"], "图集增删或替换"),
                              ([], "图集已清空"), (None, "待补查")]:
            self.observed["cat"]["images"] = images
            [task] = self.tasks()
            self.assertEqual(task["reason"], reason)
        del self.observed["cat"]
        self.assertEqual(self.tasks()[0]["reason"], "待补查")
        self.assertEqual(self.old["approved"]["cat"]["images"], ["a", "b", "c"])

    def test_shared_source(self):
        self.observed["cat"]["source"] = "dog"
        self.assertEqual(self.tasks()[0]["reason"], "来源变化")
        self.old["approved"]["cat"]["source"] = "dog"
        self.assertEqual(self.tasks(), [])
        self.observed["dog"]["images"] = ["d"]
        self.assertEqual(self.tasks()[0]["action"], "待补查")
        self.assertEqual(self.tasks()[1]["action"], "自动同步")
        self.rows["dog"]["code"] = "2099"
        self.observed["dog"]["images"] = None
        self.assertEqual(mirror(self.old, self.rows, self.tasks(), {}), ({}, {}))

    def test_identity_and_path_guards(self):
        with self.assertRaises(ValueError):
            record(self.rows, dict(self.rows["cat"], code="9999"), ["a"])
        with self.assertRaises(ValueError):
            local_file(PREVIEW, "../other.jpg")

    def test_fetch_once_per_known_version_but_always_check_unknown(self):
        a, b = "a"*64, "b"*64
        cache = {}
        calls = []
        def acquire(i):
            calls.append(i)
            return str(i)
        self.assertEqual(resolve_assets([a, b, a], cache, acquire), ["0", "1", "0"])
        self.assertEqual(resolve_assets([b, a], cache, acquire), ["1", "0"])
        self.assertEqual(calls, [0, 1])
        resolve_assets([None, None], cache, acquire)
        self.assertEqual(calls, [0, 1, 0, 1])

    def test_only_confirmed_empty_can_clear(self):
        entry = dict(self.rows["cat"], images=[])
        with patch("gallery_delta.manifest", return_value=(None, [entry])):
            for flag, expected in [(None, None), (False, None), (True, [])]:
                entry["complete"] = flag
                self.assertEqual(scan(self.rows, [PREVIEW])["cat"]["images"], expected)

    def test_plan_and_scan_reuse_across_variants(self):
        a, b = "a"*64, "b"*64
        entries = [dict(self.rows["cat"], images=[None, "b.jpg"], versions=[a, b]),
                   dict(self.rows["dog"], images=[None], versions=[b])]
        cache = {a: (PREVIEW, "a.jpg", "old")}
        with patch("gallery_delta.manifest", return_value=(None, entries)), patch("gallery_delta.digest", return_value="new") as read:
            self.assertEqual(download_plan(self.rows, [PREVIEW], cache), [{"id": "cat", "index": 1}])
            observed = scan(self.rows, [PREVIEW], cache=cache)
            self.assertEqual(observed["dog"]["images"], ["new"])
            self.assertEqual(observed["cat"]["images"], ["old", "new"])
            read.assert_called_once_with(PREVIEW, "b.jpg")
            self.assertEqual(download_plan(self.rows, [PREVIEW], cache), [])

    def test_automatic_update_explicit_removal_and_snapshot(self):
        self.old["date"] = "2026-12-11"
        self.old["locked"] = ["cat"]  # stale baseline flag must no longer override Meituan
        self.observed["cat"]["images"] = ["z"]
        self.observed["dog"]["images"] = []
        files = {"cat": [(None, None, "z")]}
        with patch("gallery_delta.render", return_value={"photo": "thumb", "gallery": ["new"]}):
            current, updates = mirror(self.old, self.rows, self.tasks(), files)
        self.assertEqual(current, {"cat": self.observed["cat"]})
        raw = json.dumps({"date": "2026-12-12", "products": list(self.rows.values())}).encode()
        previous = {"date": self.old["date"], "products": list(self.rows.values())}
        output = io.StringIO()
        with patch.object(Path, "open") as opened:
            opened.return_value.__enter__.return_value = output
            write_view(Path("view"), raw, previous, self.old, current, updates)
        cat, dog = json.loads(output.getvalue())["products"]
        self.assertEqual(cat["gallery"], ["new"])
        self.assertNotIn("photo", dog)

    def test_bad_image_keeps_same_identity_only(self):
        self.observed["cat"]["images"] = ["x"]
        files = {"cat": [(None, None, "x")]}
        tasks = self.tasks()
        with patch("gallery_delta.render", side_effect=OSError):
            current, updates = mirror(self.old, self.rows, tasks, files)
        self.assertEqual(current, self.old["approved"])
        self.assertEqual(updates, {})
        self.assertEqual(tasks[0]["action"], "待补查")
        self.rows["cat"]["name"] = "new"
        self.observed["cat"]["images"] = None
        self.assertNotIn("cat", mirror(self.old, self.rows, self.tasks(), {})[0])

