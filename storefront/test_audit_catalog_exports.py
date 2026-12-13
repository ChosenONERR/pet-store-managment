import io
import unittest
from collections import Counter
from datetime import date
from pathlib import Path
from unittest.mock import patch
from zipfile import ZipFile

from openpyxl import Workbook

import audit_catalog_exports as audit
from import_catalog import HEADERS


OLD = "2026-01-01 美团导出商品库存情况.xlsx"
NEW = "2026-01-02 美团导出商品库存情况.xlsx"


def spec(sku="900001", *, name="合成商品", code="KW9999", sale=audit.ON, expiry="", stock="1",
         base="28", discount="无", minimum="1"):
    return sku, name, "合成规格", code, base, discount, stock, sale, minimum, expiry


def batch(filename, *rows, headers=HEADERS):
    result = audit.Batch(filename, date.fromisoformat(filename[:10]))
    audit.scan_rows(result, [headers, ("平台根据商品合成说明",), *rows])
    return result


def xlsx_bytes(rows, *, sheet_name=audit.SHEET, dimension=None):
    """All test ZIP and workbook bytes stay in memory."""
    wb = Workbook()
    ws = wb.active
    ws.title = sheet_name
    for row in rows:
        ws.append(row)
    original = io.BytesIO()
    wb.save(original)
    if dimension is None:
        return original.getvalue()
    changed = io.BytesIO()
    with ZipFile(original) as source, ZipFile(changed, "w") as target:
        for name in source.namelist():
            payload = source.read(name)
            if name == "xl/worksheets/sheet1.xml":
                payload = payload.replace(b'<dimension ref="A1:J4"', b'<dimension ref="' + dimension + b'"', 1)
            target.writestr(name, payload)
    return changed.getvalue()


class AuditTests(unittest.TestCase):
    def test_explicit_transitions_use_id_even_with_same_code(self):
        old = batch(OLD, spec(), spec("900002", sale=audit.OFF), spec("900003", sale=audit.OFF))
        new = batch(NEW, spec("900002"), spec(sale=audit.OFF), spec("900003", sale=audit.OFF))
        result = audit.compare_exports(old, new)
        self.assertFalse(result.issues)
        self.assertEqual(result.down, {"900001"})
        self.assertEqual(result.up, {"900002"})
        self.assertEqual(old.specs["900001"].line, 3)
        self.assertEqual(new.specs["900001"].line, 4)
        report = audit.render_report(old, new, result, ["KW9999"])
        self.assertIn("3 → 4", report)
        self.assertIn("4 → 3", report)
        self.assertNotIn("90000", report)
        self.assertIn("未验证、不得据此发布", report)

    def test_zero_stock_expiry_and_code_or_price_changes_are_not_delisting(self):
        old = batch(OLD, spec(discount="11.49"), spec("900002", stock="0", expiry=None))
        new = batch(NEW, spec(stock="0", code="", expiry=audit.EXPIRED),
                    spec("900002", stock=3, expiry=audit.FRESH))
        result = audit.compare_exports(old, new)
        self.assertFalse(old.issues or new.issues or result.issues)
        self.assertEqual(result.sold_out, {"900001"})
        self.assertEqual(result.restocked, {"900002"})
        self.assertFalse(result.down or result.up)
        self.assertEqual(old.specs["900001"].expiry_state, audit.UNMARKED)
        self.assertEqual(old.specs["900002"].expiry_state, audit.UNMARKED)
        self.assertEqual(new.specs["900001"].expiry_state, audit.EXPIRED)
        self.assertEqual(new.specs["900002"].expiry_state, audit.FRESH)
        self.assertEqual(result.changed, Counter({"库存": 2, "货号": 1, "折扣价": 1, "过期标志": 2}))

    def test_unknown_blank_and_typo_sale_and_unfamiliar_expiry_stop(self):
        for sale in (None, "", "已下加", "下架", " 已下架 "):
            with self.subTest(sale=sale):
                old = batch(OLD, spec())
                new = batch(NEW, spec(sale=sale, expiry="否", stock=None))
                result = audit.compare_exports(old, new)
                self.assertEqual(new.specs["900001"].sale_state, audit.UNKNOWN)
                self.assertEqual(new.specs["900001"].expiry_state, audit.UNKNOWN)
                self.assertIsNone(new.specs["900001"].stock_count)
                self.assertFalse(result.down or result.up or result.sold_out)
                self.assertEqual(len(new.issues), 3)
                self.assertIn("暂停本批", audit.render_report(old, new, result))

    def test_missing_old_id_blocks_even_with_same_row_count_and_code(self):
        old = batch(OLD, spec(), spec("900002"))
        new = batch(NEW, spec("900002"), spec("900003"))
        result = audit.compare_exports(old, new)
        self.assertEqual(result.missing, {"900001"})
        self.assertEqual(result.candidates, {"900003"})
        self.assertFalse(result.down or result.up)
        self.assertIn("暂停整批", result.issues[0])
        report = audit.render_report(old, new, result)
        self.assertIn("无父商品 ID，不猜归属", report)
        self.assertNotIn("900003", report)

    def test_new_id_is_candidate_only_even_if_explicitly_active_and_same_code(self):
        old = batch(OLD, spec())
        new = batch(NEW, spec(), spec("900002"))
        result = audit.compare_exports(old, new)
        self.assertFalse(result.issues or result.missing or result.up)
        self.assertEqual(result.candidates, {"900002"})

    def test_structural_errors_prevent_comparison(self):
        healthy = batch(OLD, spec())
        bad = (
            batch(NEW, spec(), headers=HEADERS[:-1]),
            batch(NEW, spec(), headers=(*HEADERS, "库存")),
            batch(NEW, spec(), spec()),
            batch(NEW, spec()[:-1]),
            batch(NEW, spec("")),
            batch(NEW, spec(), (), spec("900002")),
            batch(NEW),
            batch(NEW, spec(base="=10+18")),
        )
        for item in bad:
            with self.subTest(issues=item.issues):
                result = audit.compare_exports(healthy, item)
                self.assertFalse(result.ran)
                self.assertTrue(result.issues)
                self.assertIn("均不可判定", audit.render_report(healthy, item, result))

    def test_missing_price_is_not_confirmed_no_discount(self):
        item = batch(NEW, spec(discount="", minimum=None))
        self.assertEqual(len(item.issues), 2)
        self.assertIn("不能当作无折扣", item.issues[-1])

    def test_sale_readiness_checks_name_minimum_and_discount_without_reclassifying(self):
        item = batch(NEW, spec(name="", minimum="0", discount="28"),
                     spec("900002", discount="29"),
                     spec("900003", sale=audit.OFF, name=None, minimum=None, discount="29"))
        self.assertEqual(len(item.issues), 4)
        self.assertIn("缺商品名称", item.issues[0])
        self.assertIn("起购数", item.issues[1])
        self.assertTrue(all("不低于原价" in issue for issue in item.issues[2:]))
        self.assertEqual(item.specs["900001"].sale_state, audit.ON)

    def test_reversed_or_same_date_is_rejected(self):
        old, new = batch(OLD, spec()), batch(NEW, spec())
        for before, after in ((new, old), (old, batch(OLD, spec()))):
            result = audit.compare_exports(before, after)
            self.assertFalse(result.ran)
            self.assertIn("日期顺序无效", result.issues[0])

    def test_typed_read_resets_wrong_dimension_and_hashes_both_times(self):
        payload = xlsx_bytes([HEADERS, spec(), spec("900002", stock="0"), spec("900003")],
                             dimension=b"A1:A4")
        with patch.object(Path, "open", side_effect=lambda *_: io.BytesIO(payload)) as opener:
            item = audit.read_export(OLD)
        self.assertEqual(opener.call_count, 2)
        self.assertEqual(item.dimension, "A1:A4")
        self.assertEqual((item.last_line, item.source_rows, len(item.specs)), (4, 3, 3))
        self.assertEqual(item.specs["900002"].stock, "0")
        self.assertEqual(item.sha_before, item.sha_after)
        self.assertFalse(item.issues)

    def test_truncated_sheet_corrupt_zip_missing_sheet_and_changed_bytes_stop(self):
        rows = [HEADERS, spec(), spec("900002"), spec("900003")]
        normal = xlsx_bytes(rows)
        cases = (
            (b"not a workbook", b"not a workbook", "无法完整读取"),
            (xlsx_bytes(rows, sheet_name="另一个表"),) * 2 + ("无法完整读取",),
            (xlsx_bytes(rows, dimension=b"A1:A5"),) * 2 + ("未达声明",),
            (normal, normal + b"changed", "SHA-256 不一致"),
        )
        for before, after, message in cases:
            with self.subTest(message=message), patch.object(
                Path, "open", side_effect=[io.BytesIO(before), io.BytesIO(after)]
            ):
                item = audit.read_export(OLD)
                self.assertFalse(item.comparable)
                self.assertIn(message, " ".join(item.issues))

    def test_invalid_filename_does_not_open_source(self):
        with patch.object(Path, "open") as opener:
            item = audit.read_export("2026-02-30 美团导出商品库存情况.xlsx")
        opener.assert_not_called()
        self.assertIsNone(item.day)
        self.assertTrue(item.issues)

    def test_direct_unc_does_not_open_source(self):
        with patch.object(Path, "open") as opener:
            item = audit.read_export(r"\\server\share" + "/" + NEW)
        opener.assert_not_called()
        self.assertIn("拒绝直接 UNC", item.issues[0])


if __name__ == "__main__":
    unittest.main()
