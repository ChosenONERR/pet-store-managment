from hashlib import sha256
import io
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

from verify_catalog_delivery import read_receipt, verify_delivery


FILENAME = "2026-12-07 美团导出商品库存情况.xlsx"
WHOLE = b"synthetic final export bytes"
EXPECTED = {
    "shop_id": "123456",
    "expected_day": "2026-12-07",
    "window_start": "2026-12-08T00:00:00+08:00",
    "window_end": "2026-12-08T03:00:00+08:00",
    "observed_at": "2026-12-08T01:00:00+08:00",
}
SAMPLE = {
    "version": 1, "shop_id": EXPECTED["shop_id"], "batch_date": EXPECTED["expected_day"],
    "scope": "all_products", "source": "new_export", "result": "completed",
    "completed_at": "2026-12-08T00:55:00+08:00", "task_fingerprint": "a" * 64,
    "filename": FILENAME, "size_bytes": len(WHOLE), "sha256": sha256(WHOLE).hexdigest(),
}


class DeliveryTests(unittest.TestCase):
    def test_binds_correct_store_and_day_to_bytes_in_asia_shanghai_window(self):
        with TemporaryDirectory(prefix="catalog-delivery-test-") as scratch:
            final = Path(scratch) / FILENAME
            final.write_bytes(WHOLE)
            before = final.stat().st_mtime_ns
            value = verify_delivery({**SAMPLE, "completed_at": "2026-12-07T16:55:00Z"}, final, **EXPECTED)
            self.assertEqual(value.isoformat(), "2026-12-07")
            self.assertEqual(final.read_bytes(), WHOLE)
            self.assertEqual(final.stat().st_mtime_ns, before)

    def test_wrong_store_day_scope_fallback_or_not_complete_never_reads_export(self):
        failures = [
            ({"shop_id": "543210"}, "门店或业务日期"),
            ({"batch_date": "2026-12-08"}, "门店或业务日期"),
            ({"scope": "selected_products"}, "全量导出"),
            ({"source": "existing_file_fallback"}, "回退"),
            ({"source": "provided_file"}, "外部提供"),
            ({"source": "concurrent_export_reused"}, "回退"),
            ({"result": "working"}, "未完成"),
        ]
        for overrides, message in failures:
            with self.subTest(overrides=overrides), patch.object(Path, "open") as opener:
                with self.assertRaisesRegex(ValueError, message):
                    verify_delivery({**SAMPLE, **overrides}, FILENAME, **EXPECTED)
                opener.assert_not_called()

    def test_old_future_and_naive_timestamps_fail(self):
        examples = [
            ("2026-12-07T23:59:59+08:00", "时间不在"),
            ("2026-12-08T03:00:00+08:00", "时间不在"),
            ("2026-12-08T01:00:01+08:00", "晚于校验时间"),
            ("2026-12-08T00:55:00", "带时区"),
            ("2026-12-08T00:55:00+99:00", "时间无效"),
        ]
        for value, message in examples:
            with self.subTest(value=value), self.assertRaisesRegex(ValueError, message):
                verify_delivery({**SAMPLE, "completed_at": value}, FILENAME, **EXPECTED)

    def test_partial_wrong_name_missing_file_size_and_equal_size_changed_bytes(self):
        for name in (FILENAME + ".partial", "2026-12-08 美团导出商品库存情况.xlsx"):
            with self.assertRaisesRegex(ValueError, "正式导出"):
                verify_delivery(SAMPLE, name, **EXPECTED)
        with TemporaryDirectory(prefix="catalog-delivery-test-") as scratch:
            final = Path(scratch) / FILENAME
            with self.assertRaises(FileNotFoundError):
                verify_delivery(SAMPLE, final, **EXPECTED)
            for swapped, message in ((b"short", "大小"), (b"x" * len(WHOLE), "SHA-256")):
                final.write_bytes(swapped)
                with self.assertRaisesRegex(ValueError, message):
                    verify_delivery(SAMPLE, final, **EXPECTED)
                self.assertEqual(final.read_bytes(), swapped)

    def test_malformed_or_extraneous_receipt_fields_and_missing_receipt_fail(self):
        for values in ({"version": True}, {"download_url": "not persisted"}, {"sha256": "no"},
                       {"size_bytes": True}, {"task_fingerprint": ["not", "a", "hash"]}):
            with self.subTest(values=values), self.assertRaises(ValueError):
                verify_delivery({**SAMPLE, **values}, FILENAME, **EXPECTED)
        for invalid, reason in [(b'{"x":1,"x":2}', "重复"), (b"bad json", "JSON"),
                                (b"", "大小"), (b"a" * 8193, "大小")]:
            with patch.object(Path, "open", return_value=io.BytesIO(invalid)):
                with self.assertRaisesRegex(ValueError, reason):
                    read_receipt("proof.json")
        with TemporaryDirectory(prefix="catalog-delivery-test-") as scratch:
            with self.assertRaises(FileNotFoundError):
                read_receipt(Path(scratch) / "absent.json")

    def test_direct_remote_paths_fail_before_opening(self):
        for remote in ("//remote/share/proof.json", r"\\remote\share\proof.json", "https://example.invalid/file"):
            with self.subTest(remote=remote), patch.object(Path, "open") as opener:
                with self.assertRaisesRegex(ValueError, "本地"):
                    read_receipt(remote)
                opener.assert_not_called()

    def test_file_changed_during_verification_is_rejected(self):
        with TemporaryDirectory(prefix="catalog-delivery-test-") as scratch:
            final = Path(scratch) / FILENAME
            final.write_bytes(WHOLE)

            def changed(stream, _):
                info = final.stat()
                from os import utime
                utime(final, ns=(info.st_atime_ns, info.st_mtime_ns + 2_000_000_000))
                return sha256(stream.read())

            with patch("verify_catalog_delivery.file_digest", side_effect=changed):
                with self.assertRaisesRegex(ValueError, "发生变化"):
                    verify_delivery(SAMPLE, final, **EXPECTED)


if __name__ == "__main__":
    unittest.main()
