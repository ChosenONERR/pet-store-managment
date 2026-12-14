import sys
import json
from hashlib import sha256
from tempfile import TemporaryDirectory
from io import BytesIO
from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

from openpyxl import Workbook

sys.path.insert(0, str(Path(__file__).resolve().parent / "v2"))
import sync_catalog as sync
import check_night
import trial_sync
from check_meituan_export import shared_match
from read_source import HEADERS, CATEGORY_HEADERS


def payload(*, categories=False, omit=False, down=False, edit=False, invalid=False, minimum=1):
    book = Workbook()
    sheet = book.active
    sheet.title = "商品下载"
    sheet.append(HEADERS + (CATEGORY_HEADERS if categories else ()))
    for i in range(6 + int(edit) - int(omit)):
        changed = edit and i == 0
        row = [str(500000 + i), "新品" if changed else "猫粮", "2kg", "kw1001",
               18 if changed else 20, 0 if changed else 3, minimum, "已下架" if i == 5 and down else "售卖中",
               "未过期", "无" if changed else 12, 18]
        if invalid and i == 0:
            row[5] = "=1+2"
        sheet.append(row + (["主粮>猫粮", 1] if categories else []))
    stream = BytesIO()
    book.save(stream)
    book.close()
    return stream.getvalue()


class SyncCatalogTest(TestCase):
    def test_tier_discounts_do_not_become_single_prices(self):
        before = sync.read_batch(payload(), "2026-12-11", None)
        after = sync.read_batch(payload(minimum=2), "2026-12-12", None)
        row = after[2]["500000"]
        self.assertIsNone(row["shopDiscount"])
        self.assertEqual(row["tierDiscount"], 12)
        diff = check_night.compare(before, after, 6)["different"]
        self.assertEqual((diff["minimum"], diff["tierDiscount"]), (6, 6))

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

    def test_shared_file_before_any_healthy_ledger_record(self):
        day = "2026-12-13"
        raw = payload(down=True)
        digest = sha256(raw).hexdigest()
        task = sha256("\0".join(("catalog-task-v1", "34264452", "123")).encode()).hexdigest()
        evidence = dict(version=1, batch_date=day, size_bytes=len(raw), sha256=digest,
                        same_store=True, single_new=True, task_fingerprint=task,
                        task_time="2026.12.14 00:01:00")
        row = dict(id="123", time="00:01:00")
        self.assertTrue(shared_match([row], "2026.12.14", evidence))
        for rows in ([], [row, row], [dict(row, id="456")], [dict(row, time="00:02:00")]):
            self.assertFalse(shared_match(rows, "2026.12.14", evidence))
        with TemporaryDirectory() as tmp, patch.object(check_night, "INVENTORY", Path(tmp).resolve()), \
                patch.object(check_night, "HISTORY", Path(tmp) / "missing.json"), \
                patch.object(check_night, "reference_batch", return_value=(None, self.old)):
            marker = Path(tmp) / f"night_export_{day}.ready.json"
            path = check_night.INVENTORY / f"{day} 美团导出商品库存情况.xlsx"
            path.write_bytes(raw)
            marker.write_text(json.dumps(evidence))
            _, _, status, _ = check_night.load_shared(day, digest, {})
            self.assertEqual((status["specs"], status["selling"]), (6, 5))
            self.assertFalse(status["download"]["scopeConfirmed"])
            self.assertFalse(status["deliveryVerified"])
            for error in (dict(same_store=False), dict(single_new=False), dict(batch_date="2026-12-12"),
                          dict(submission_fingerprint="c"*64), dict(size_bytes=1)):
                marker.write_text(json.dumps(evidence | error))
                self.assertRaises(ValueError, check_night.load_shared, day, digest, {})
            marker.write_text(json.dumps(evidence))
            path.write_bytes(raw[::-1])
            self.assertRaises(ValueError, check_night.load_shared, day, digest, {})

    def test_nightly_report_is_not_delivery_proof(self):
        night = sync.read_batch(payload(), "2026-12-11", None)
        report = check_night.compare(self.old, night, 6)
        self.assertFalse(report["hasCategoryColumns"])
        self.assertFalse(report["deliveryVerified"])
        self.assertEqual(report["onlyInReference"], 0)
        self.assertFalse(any(report["different"].values()))
        with self.assertRaises(ValueError):
            check_night.compare(self.old, night, 7)

    def test_trial_rebuilds_in_memory_but_does_not_merge_changed_codes(self):
        day = "2026-12-13"
        def batch(date, *, identities):
            night = sync.read_batch(payload(), date, None, identities=identities)
            status = check_night.compare(self.old, night, 6)
            status["download"] = check_night.inspect_download(None, date, 0, "")
            return self.old, night, status

        changed = False
        scans = []
        def collect(_, *, categories, preview_ids, check_offers):
            scans.append(check_offers)
            categories.append([1, "主粮", [[2, "猫粮"]]])
            rows = {}
            for sku in preview_ids:
                product = dict(id=int(sku), name="猫粮", tags=[[2, "猫粮", 2, 1, 1]],
                               tagCount=1, images=[""], cover="")
                code = "kw9999" if changed and sku == "500000" else "kw1001"
                rows[sku] = (product, dict(id=int(sku), spec="2kg", code=code))
                if check_offers:
                    rows[sku][1].update(stock=0 if sku == "500000" else 3, price=20, unit="份",
                                        minimum=1, discount=None if sku == "500000" else 12)
            return rows, len(rows), 1

        with patch.object(trial_sync, "HISTORY") as history, patch.object(trial_sync, "merchant"), \
                patch.object(trial_sync, "load_night", batch), patch.object(trial_sync, "collect", collect), \
                patch.object(trial_sync, "history_check", return_value={}), \
                patch.object(trial_sync, "photo_reference", return_value={"products": {}, "approved": {}}):
            history.read_bytes.return_value = b"stable"
            result = trial_sync.trial(day)
            self.assertFalse(result["report"]["submissionMatched"])
            self.assertNotIn("chain", result["preview"])
            self.assertEqual(len(result["preview"]["skuParents"]), 6)
            self.assertEqual(result["preview"]["sourceRows"][0]["paths"], ["主粮>猫粮"])
            test_input = batch(day, identities={})
            evidence = dict(page_products=6, dialog_products=6)
            def shared(date, digest, ids):
                return (*batch(date, identities=ids), evidence)
            with patch.object(trial_sync, "load_shared", shared), \
                    patch.object(trial_sync, "shared_input", return_value=(evidence, None, None)), \
                    patch.object(trial_sync, "previous_cache", return_value=({}, {"removed": "old"})), \
                    patch.object(trial_sync, "history_check", return_value={"historyMatched": True}), \
                    patch.object(history, "read_bytes", side_effect=AssertionError("must not read ledger")):
                shared_result = trial_sync.trial(day, "a"*64)
                self.assertTrue(shared_result["report"]["historyMatched"])
                self.assertEqual(scans, [False, True])
                self.assertEqual(shared_result["report"]["offers"],
                                 dict(affected=1, differences={"stock": 1}, unknown={"discount": 1}))
                self.assertFalse(shared_result["report"]["scopeConfirmed"])
                self.assertEqual(shared_result["report"]["membershipIssues"], 1)
                self.assertNotIn("chain", shared_result["preview"])
                self.assertEqual(len(shared_result["preview"]["sourceRows"]), len(test_input[1][2]))
                evidence["page_products"] = 7
                self.assertRaises(ValueError, trial_sync.trial, day, "a"*64)
            # Explicit owner message: no previous ledger, no all_products marker.
            task = sha256("\0".join(("catalog-task-v1", "34264452", "123")).encode()).hexdigest()
            receipt = dict(version=1, task_fingerprint=task, submission_fingerprint=task,
                           same_store=True, single_new=True, scope="unknown", task_time="2026.12.13 14:22:05")
            row = dict(id="123", time="14:22:05", href="fixture")
            request = dict(catalogEvidence=receipt, downloadUrl="fixture")
            def fresh(*args, **kwargs):
                items, count, pages = collect(*args, **kwargs)
                items["500000"][1].update(stock=3, discount=12)
                return items, count, pages
            with patch.object(history, "read_bytes", side_effect=AssertionError("no ledger")), \
                    patch.object(trial_sync, "history_rows", return_value=[row]), \
                    patch.object(trial_sync, "remote_bytes", return_value=payload()) as fetch, \
                    patch.object(trial_sync, "reference_batch", return_value=(None, self.old)), \
                    patch.object(trial_sync, "seed", return_value=({}, {})), \
                    patch.object(trial_sync, "sync_photos", return_value=({}, {"retry": 0})):
                blocked = trial_sync.trial(day, owner=request)
                self.assertFalse(blocked["report"]["coverageVerified"])
                self.assertNotIn("preview", blocked)
                with patch.object(trial_sync, "collect", fresh):
                    full = trial_sync.trial(day, owner=request)
                    self.assertTrue(full["report"]["coverageVerified"])
                    self.assertFalse(full["report"]["scopeConfirmed"])
                    self.assertEqual(len(full["preview"]["sourceRows"]), 6)
                request["downloadUrl"] = "wrong"
                self.assertRaises(ValueError, trial_sync.trial, day, owner=request)
                self.assertEqual(fetch.call_count, 2)
            changed = True
            result = trial_sync.trial(day)
            self.assertNotIn("preview", result)
            self.assertEqual(result["report"]["comparison"]["mismatched"], {"code": 1})
            history.read_bytes.side_effect = [b"old", b"new"]
            self.assertRaises(ValueError, trial_sync.trial, day)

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
