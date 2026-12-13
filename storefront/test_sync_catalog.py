import sys
from io import BytesIO
from pathlib import Path
from unittest import TestCase

from openpyxl import Workbook

sys.path.insert(0, str(Path(__file__).resolve().parent / "v2"))
import sync_catalog as sync
import check_night
from read_source import HEADERS, CATEGORY_HEADERS


def payload(*, categories=False, omit=False, down=False, edit=False, invalid=False):
    book = Workbook()
    sheet = book.active
    sheet.title = "商品下载"
    sheet.append(HEADERS + (CATEGORY_HEADERS if categories else ()))
    for i in range(6 + int(edit) - int(omit)):
        changed = edit and i == 0
        row = [str(500000 + i), "新品" if changed else "猫粮", "2kg", "kw1001",
               18 if changed else 20, 0 if changed else 3, 1, "已下架" if i == 5 and down else "售卖中",
               "未过期", "无" if changed else 12, 18]
        if invalid and i == 0:
            row[5] = "=1+2"
        sheet.append(row + (["主粮>猫粮", 1] if categories else []))
    stream = BytesIO()
    book.save(stream)
    book.close()
    return stream.getvalue()


class SyncCatalogTest(TestCase):
    def test_download_record_binds_day_file_and_explicit_submission(self):
        day, task, digest = "2026-12-13", "a" * 64, "b" * 64
        evidence = dict(version=1, batch_date=day, size_bytes=123, sha256=digest,
                        task_fingerprint=task, submission_fingerprint=task,
                        same_store=True, single_new=True, scope="all_products",
                        page_products=20, dialog_products=20)
        def inspect(value, expected=task):
            return check_night.inspect_download(value, day, 123, digest, expected)
        self.assertTrue(inspect(evidence)["scopeConfirmed"])
        self.assertTrue(inspect(evidence)["historyMatched"])
        self.assertFalse(inspect(None)["recorded"])
        for change in (dict(scope="unknown"), dict(single_new=False), dict(same_store=False),
                       dict(submission_fingerprint=None), dict(dialog_products=19)):
            self.assertFalse(inspect(evidence | change)["scopeConfirmed"])
        for change in (dict(sha256=task), dict(batch_date="2026-12-12"), dict(size_bytes=124)):
            self.assertRaises(ValueError, inspect, evidence | change)
        self.assertRaises(ValueError, inspect, evidence, "c" * 64)

    def setUp(self):
        self.old = sync.read_batch(payload(categories=True), "2026-12-12", None)
        self.tree = [["主粮", ["猫粮"]]]

    def test_nightly_report_is_not_delivery_proof(self):
        night = sync.read_batch(payload(), "2026-12-11", None)
        report = check_night.compare(self.old, night, 6)
        self.assertFalse(report["hasCategoryColumns"])
        self.assertFalse(report["deliveryVerified"])
        self.assertEqual(report["onlyInReference"], 0)
        self.assertFalse(any(report["different"].values()))
        with self.assertRaises(ValueError):
            check_night.compare(self.old, night, 7)

    def test_observed_categories_cover_every_active_spec_and_do_not_override_export(self):
        ids = {}
        new = sync.read_batch(payload(edit=True, down=True), "2026-12-13", None, identities=ids)
        self.assertEqual(len(ids), 7)
        self.assertNotIn("500005", new[2])
        self.assertIn("500005", ids)
        _, report = sync.advance(self.old, new, self.tree)
        block = {"tree": [["新品", []]], "paths": {sku: ["新品"] for sku in new[2]}}
        partial = dict(block, paths=dict(list(block["paths"].items())[1:]))
        self.assertRaises(ValueError, sync.apply_categories, new[2], partial, report)
        self.assertEqual(sync.apply_categories(new[2], block, report), block["tree"])
        self.assertTrue(all(row["paths"] == ["新品"] for row in new[2].values()))
        self.assertEqual(report["pendingPaths"], 0)
        other = dict(block, paths={sku: ["新品"] for sku in self.old[2]})
        self.assertRaises(ValueError, sync.apply_categories, self.old[2], other, report)
        self.assertEqual(self.old[2]["500000"]["paths"], ["主粮>猫粮"])

    def test_parent_evidence_covers_off_shelf_skus_too(self):
        audit, _, active = sync.read_batch(payload(down=True), "2026-12-13", None)
        parents = {sku: "a" * 64 for sku in audit.specs}
        self.assertEqual(sync.verified_parents(audit, {"skuParents": parents}), parents)
        for bad in (None, {k: parents[k] for k in active}, parents | {"500005": "bad"}):
            self.assertRaises(ValueError, sync.verified_parents, audit, {"skuParents": bad})

    def test_only_requested_healthy_new_night(self):
        day = "2026-12-11"
        path = check_night.INVENTORY / f"{day} 美团导出商品库存情况.xlsx"
        inv = dict(snapshot_date=day, source="new_export", degraded=False, duplicate_sku_ids=0,
                   formula_verification="success", exported_rows=6, inventory_file=str(path))
        run = dict(date=day, ok=True, mode="night", dry_run=False, sync_skipped=False,
                   inventory_skipped=False, degraded=False, recovery_required=False, inventory_sync=inv)
        self.assertEqual(check_night.inventory_file(run, day), (path, 6))
        for error in (dict(date="2026-12-10"), dict(mode="hourly"), dict(dry_run=True),
                      dict(recovery_required=True), dict(inventory_skipped=True), dict(degraded=True)):
            with self.assertRaises(ValueError):
                check_night.inventory_file(run | error, day)
        for error in (dict(source="existing_file_fallback"), dict(source="concurrent_export_reused"),
                      dict(inventory_file="other.xlsx"), dict(duplicate_sku_ids=1), dict(degraded=True)):
            with self.assertRaises(ValueError):
                check_night.inventory_file(dict(run, inventory_sync=inv | error), day)

    def test_title_stock_price_removal_and_new_sku_with_reused_code(self):
        new = sync.read_batch(payload(edit=True, down=True), "2026-12-13", None)
        tree, report = sync.advance(self.old, new, self.tree)
        self.assertEqual((report["new"], report["down"]), (1, 1))
        for key in ("name", "quantity", "originalPrice", "shopDiscount"):
            self.assertEqual(report["changed"][key], 1)
        self.assertEqual(report["retainedPaths"], 4)
        self.assertEqual(report["pendingPaths"], 2)
        self.assertEqual(new[2]["500001"]["paths"], ["主粮>猫粮"])
        self.assertEqual(new[2]["500006"]["paths"], ["待分类"])
        self.assertEqual(tree[-1], ("待分类", []))
        self.assertNotIn("500005", new[2])
        self.assertEqual(new[2]["500000"]["quantity"], 0)
        self.assertIsNone(new[2]["500000"]["shopDiscount"])
        self.assertEqual(new[2]["500000"]["originalPrice"], 18)
        again = sync.read_batch(payload(edit=True, down=True), "2026-12-14", None)
        self.assertEqual(sync.advance(new, again, tree)[1]["pendingPaths"], 2)

    def test_refuse_partial_formula_old_or_same_day(self):
        with self.assertRaises(ValueError):
            sync.read_batch(payload(invalid=True), "2026-12-13", None)
        for day, omit in (("2026-12-12", False), ("2026-12-11", False), ("2026-12-13", True)):
            new = sync.read_batch(payload(omit=omit), day, None)
            with self.assertRaises(ValueError):
                sync.advance(self.old, new, self.tree)

    def test_shared_gallery_does_not_survive_changed_source(self):
        rows = self.old[1]["products"]
        baseline = {"products": {p["id"]: sync.identity(p) for p in rows},
                    "approved": {"500001": {"source": "500000"}}}
        self.assertIn("500001", sync.carry(baseline, rows))
        self.assertNotIn("500001", sync.carry(baseline, rows, {"500000"}))
        self.assertNotIn("500001", sync.carry(baseline, rows, {"500001"}))
        rows[0]["name"] = "换品"
        self.assertNotIn("500001", sync.carry(baseline, rows))

    def test_new_category_and_second_level_keep_store_order(self):
        rows = self.old[2]
        rows["500000"]["paths"] = ["主粮>犬粮", "新品>零食"]
        tree, kept, missing = sync.categories(self.tree, {}, rows)
        self.assertEqual((kept, missing), (0, 0))
        self.assertEqual(tree, [("主粮", ["猫粮", "犬粮"]), ("新品", ["零食"])])
