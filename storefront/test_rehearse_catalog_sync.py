from contextlib import redirect_stderr
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import rehearse_catalog_sync as sync


def row(sku, stock=True, price=10, kind="regular", **extra):
    return {"id": sku, "name": "sample", "inStock": stock, "price": price, "priceKind": kind, **extra}


def batch(day="2026-12-06", ids="abcde", *, source=None, **stats):
    products = [row(sku) for sku in ids]
    total = len(products) if source is None else source
    return {"version": 1, "date": day, "products": products,
            "stats": {"source_rows": total, "active_specs": len(products), "off_sale": total - len(products), **stats}}


def raw(snapshot):
    return json.dumps(snapshot, ensure_ascii=False).encode("utf-8")


class RehearsalTest(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory(prefix="storefront-sync-test-")
        self.addCleanup(temp.cleanup)
        self.target = Path(temp.name) / "accepted.json"
        self.original = raw(batch(source=10))
        sync.accept_batch(self.original, self.target)

    def assert_rejected(self, payload, reason):
        with self.assertRaisesRegex(ValueError, reason):
            sync.accept_batch(payload, self.target)
        self.assertEqual(self.target.read_bytes(), self.original)

    def test_newer_batch_at_exact_threshold_replaces_original_bytes(self):
        candidate = raw(batch("2026-12-07", ids="abcdX", source=8)) + b"\n"
        with patch.object(sync.os, "replace", wraps=sync.os.replace) as replace:
            sync.accept_batch(candidate, self.target)
        replace.assert_called_once()
        stage, target = replace.call_args.args
        self.assertEqual(stage.parent, target.parent)
        self.assertEqual(self.target.read_bytes(), candidate)
        self.assertEqual(list(self.target.parent.iterdir()), [self.target])

    def test_identical_or_reformatted_replay_does_not_write_but_same_day_changes_rejected(self):
        with patch.object(sync, "atomic_write") as write:
            snapshot, rows = sync.accept_batch(self.original, self.target)
            self.assertEqual(snapshot["date"], "2026-12-06")
            self.assertEqual(len(rows), 5)
            reformatted = json.dumps(batch(source=10), sort_keys=True, indent=2).encode()
            self.assertNotEqual(reformatted, self.original)
            sync.accept_batch(reformatted, self.target)
            self.assertEqual(self.target.read_bytes(), self.original)
            for field, value in (("price", 11), ("inStock", False)):
                with self.subTest(field=field):
                    candidate = batch(source=10)
                    candidate["products"][0][field] = value
                    if field == "inStock":
                        candidate["stats"]["sold_out"] = 1
                    self.assert_rejected(raw(candidate), "日期必须晚于")
            write.assert_not_called()

    def test_bad_json_duplicate_sku_duplicate_key_empty_and_older_batches(self):
        for payload, reason in (
            (b"{", "Expecting"), (b'{"version":1,"version":1}', "对象键重复"),
            (raw(batch("2026-12-07", ids="abcda")), "ID 重复"),
            (raw(batch("2026-12-07", ids="")), "非空列表"),
            (raw(batch("2026-12-05", source=10)), "日期必须晚于"),
        ):
            with self.subTest(payload=payload):
                self.assert_rejected(payload, reason)

    def test_obvious_truncation_with_consistent_stats_rejects_either_guard(self):
        self.assert_rejected(raw(batch("2026-12-07", source=7)), "来源行数 7/10")
        self.assert_rejected(raw(batch("2026-12-07", ids="abcXY", source=10)), "旧 SKU 保留数 3/5")

    def test_invalid_schema_types_and_statistics_preserve_previous_bytes(self):
        for key, value, reason in (
            ("version", True, "v1"), ("date", "20261207", "YYYY-MM-DD"),
            ("id", "  ", "ID 无效"), ("name", "", "名称为空"), ("inStock", 0, "库存状态类型"),
            ("price", True, "价格或价类"), ("price", "10", "价格或价类"), ("price", None, "价格或价类"),
            ("price", float("inf"), "非法 JSON 数值"), ("priceKind", "other", "价格或价类"),
            ("minimum", 2, "多件起购档不能指定单买价"),
            ("offer", {"unitPrice": "10"}, "档位价格"),
            ("active_specs", 4, "stats.active_specs"), ("source_rows", 9, "source_rows"),
            ("regular_price", 4, "stats.regular_price"), ("sold_out", 1, "stats.sold_out"),
        ):
            with self.subTest(key=key, value=value):
                candidate = batch("2026-12-07", source=10)
                obj = (candidate if key in candidate else candidate["stats"] if key in
                       {"active_specs", "source_rows", "regular_price", "sold_out"} else candidate["products"][0])
                obj[key] = value
                self.assert_rejected(raw(candidate), reason)

    def test_failed_atomic_replace_preserves_bytes(self):
        with patch.object(sync.os, "replace", side_effect=OSError("simulated replacement failure")):
            with self.assertRaisesRegex(OSError, "simulated"):
                sync.accept_batch(raw(batch("2026-12-07", source=10)), self.target)
        self.assertEqual(self.target.read_bytes(), self.original)
        self.assertEqual(list(self.target.parent.iterdir()), [self.target])

    def test_code_and_shelf_follow_importer_mapping(self):
        for code, shelf, reason in (("209", 2, "code 无效"), ("KW2089", 2, "code 无效"),
                                     ("2089", 3, "code/shelf 不一致"), ("2089", None, "code/shelf 不一致"),
                                     ("1010", True, "code/shelf 不一致"), (None, 2, "code/shelf 不一致"),
                                     ("7000", 7, "code/shelf 不一致")):
            with self.subTest(code=code, shelf=shelf):
                candidate = batch("2026-12-07", source=10)
                candidate["products"][0].update(code=code, shelf=shelf)
                self.assert_rejected(raw(candidate), reason)
        valid = batch("2026-12-07", source=10)
        for product, (code, shelf) in zip(valid["products"], (("2089", 2), ("7000", None), (None, None))):
            product.update(code=code, shelf=shelf)
        sync.accept_batch(raw(valid), self.target)
        self.assertEqual(self.target.read_bytes(), raw(valid))

    def test_compare_by_sku_counts_price_fields_once_and_ignores_group_switch(self):
        old = {p["id"]: p for p in (
            row("a", code="2099", shelf=2), row("b", price=11.49, kind="snapshot"), row("c", True),
            row("d", False, None, None), row("e", None, None, None), row("f"), row("missing", code="2099"),
        )}
        new = {p["id"]: p for p in (
            row("a", groupId="reviewed", minimum=1, offer={"unitPrice": 10}), row("b", price=28), row("c", False, None, None),
            row("d", None), row("e", True, None, None), row("f", kind="snapshot"), row("new", code="2099"),
        )}
        added, missing, stock, price, location, group = sync.compare(old, new)
        self.assertEqual((added, missing, stock, location, group), (["new"], ["missing"], ["c", "d", "e"], ["a"], ["a"]))
        self.assertEqual(price, dict(zip("abcdef", ("可比且未变", "金额变动", "转为无法核实", "恢复可比", "两批均无法核实", "仅价类切换"))))

    def test_report_rehearsal_lists_replay_and_failures_without_promising_completeness(self):
        report = sync.render_report(*sync.rehearse(self.original, raw(batch("2026-12-07", source=10))))
        for text in ("仅换排版重送", "同日异内容（实际库存变化）：已拒绝", "日期回退：已拒绝", "统计自洽但明显残缺：已拒绝",
                     "不是下架判定", "不证明平台全集", "稳定的父商品归属来源"):
            self.assertIn(text, report)

    def test_rehearsal_can_take_equivalent_same_day_inputs(self):
        report = sync.render_report(*sync.rehearse(self.original, b"\n" + self.original))
        self.assertIn("接受首份后不再次替换暂存版", report)

    def test_cli_rejects_direct_unc_before_resolving_either_input(self):
        for path in (r"\\server\share\snapshot.json", "//server/share/snapshot.json", r"\\?\UNC\server\share\snapshot.json"):
            for inputs in ((path, "local.json"), ("local.json", path)):
                with self.subTest(inputs=inputs), patch("sys.argv", ["rehearse_catalog_sync.py", *inputs]), \
                        patch.object(sync.Path, "resolve") as resolve, redirect_stderr(StringIO()) as stderr:
                    with self.assertRaises(SystemExit) as exit_code:
                        sync.main()
                    self.assertEqual(exit_code.exception.code, 1)
                    self.assertIn("不接受直接 UNC", stderr.getvalue())
                    resolve.assert_not_called()
