from dataclasses import asdict, replace
from datetime import datetime
from hashlib import sha256
from io import BytesIO
import os
from pathlib import Path
import stat
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch
from zipfile import ZipFile

import finalize_catalog_download as handoff
from verify_catalog_delivery import FIELDS, read_receipt, verify_delivery


SHOP = "123456"
DAY = "2026-12-07"
START = "2026-12-08T00:00:00+08:00"
END = "2026-12-08T03:00:00+08:00"
NOW = "2026-12-08T01:00:00+08:00"
COMPLETED = "2026-12-08T00:55:00+08:00"
TASK = handoff.ObservedTask("platform-new-23918", SHOP, "all_products", "completed")
EXPECTED = dict(shop_id=SHOP, expected_day=DAY, window_start=START, window_end=END)
WS = handoff.MAIN_NS
REL = handoff.OFFICE_REL
PKG = handoff.PACKAGE_REL
CELL = b"binder-fixture"


def xlsx(*, sheet=True, sheet_xml=None):
    stream = BytesIO()
    with ZipFile(stream, "w") as archive:
        archive.writestr("[Content_Types].xml", (
            f'<Types xmlns="{handoff.CONTENT_TYPES}">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
            '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
            '</Types>'
        ))
        archive.writestr("_rels/.rels", (
            f'<Relationships xmlns="{PKG}"><Relationship Id="rId1" Type="{REL}/officeDocument" '
            'Target="xl/workbook.xml"/></Relationships>'
        ))
        archive.writestr("xl/workbook.xml", (
            f'<workbook xmlns="{WS}" xmlns:r="{REL}"><sheets>'
            '<sheet name="商品下载" sheetId="1" r:id="rId1"/></sheets></workbook>'
        ))
        archive.writestr("xl/_rels/workbook.xml.rels", (
            f'<Relationships xmlns="{PKG}"><Relationship Id="rId1" Type="{REL}/worksheet" '
            'Target="worksheets/sheet1.xml"/></Relationships>'
        ))
        if sheet:
            archive.writestr("xl/worksheets/sheet1.xml", sheet_xml if sheet_xml is not None else (
                f'<worksheet xmlns="{WS}"><sheetData><row r="1">'
                f'<c r="A1" t="inlineStr"><is><t>{CELL.decode()}</t></is></c>'
                '</row></sheetData></worksheet>'
            ))
    return stream.getvalue()


class FinalizeCatalogTests(unittest.TestCase):
    def setUp(self):
        sandbox = TemporaryDirectory(prefix="catalog-finalize-test-")
        self.addCleanup(sandbox.cleanup)
        root = Path(sandbox.name).resolve()
        self.local_appdata = root / "LocalAppData"
        self.local_appdata.mkdir(mode=0o700)
        self.enterContext(patch.dict(os.environ, {"LOCALAPPDATA": str(self.local_appdata)}))
        self.private = self.local_appdata / "delivery"
        self.private.mkdir(mode=0o700)
        self.target = self.private / f"catalog-{SHOP}-{DAY}"
        self.partial = root / "arbitrary.partial"
        self.payload = xlsx()
        self.partial.write_bytes(self.payload)
        self.evidence = self.evidence_for(self.payload)

    def evidence_for(self, payload):
        return handoff.CompletedDownloadEvidence(
            batch_date=DAY, before_task_keys=frozenset({"older-1"}),
            observed_tasks=(replace(TASK, key="older-1"), TASK),
            created_task_key=TASK.key, downloaded_task_key=TASK.key, partial_path=self.partial,
            size_bytes=len(payload), sha256=sha256(payload).hexdigest(), completed_at=COMPLETED,
        )

    def run_handoff(self, evidence=None, partial=None, **options):
        return handoff.finalize_catalog_download(
            self.partial if partial is None else partial,
            read_trusted_download=lambda: self.evidence if evidence is None else evidence,
            **{**EXPECTED, "private_root": self.private, "expected_task_key": TASK.key,
               "clock": lambda: datetime.fromisoformat(NOW), **options},
        )

    def assert_unpublished(self):
        self.assertEqual(list(self.private.iterdir()), [])

    def test_commits_only_xlsx_and_v1_receipt_without_touching_partial(self):
        old_mtime = self.partial.stat().st_mtime_ns
        export, receipt = self.run_handoff()
        self.assertEqual(list(self.private.iterdir()), [self.target])
        self.assertEqual(set(self.target.iterdir()), {export, receipt})
        self.assertEqual(export.read_bytes(), self.payload)
        self.assertEqual(self.partial.read_bytes(), self.payload)
        self.assertEqual(self.partial.stat().st_mtime_ns, old_mtime)
        record = read_receipt(receipt)
        self.assertEqual(set(record), FIELDS)
        self.assertEqual(record["completed_at"], "2026-12-07T16:55:00+00:00")
        self.assertNotIn(TASK.key, receipt.read_text(encoding="utf-8"))
        self.assertEqual(record["task_fingerprint"], sha256(f"catalog-task-v1\0{SHOP}\0{TASK.key}".encode()).hexdigest())
        for path in (export, receipt):
            self.assertFalse(path.stat().st_mode & stat.S_IWUSR)
        self.assertEqual(verify_delivery(record, export, **EXPECTED, observed_at=NOW).isoformat(), DAY)

    def test_rejects_untrusted_or_ambiguous_task_before_opening_a_file(self):
        failures = (
            {"downloadUrl": "https://example.invalid/link", "taskKey": TASK.key},
            replace(self.evidence, batch_date="2026-12-06"),
            replace(self.evidence, before_task_keys=frozenset({"older-1", TASK.key})),
            replace(self.evidence, observed_tasks=(TASK, replace(TASK, key="other", result="working"))),
            replace(self.evidence, observed_tasks=(TASK, TASK)),
            replace(self.evidence, created_task_key="another-task"),
            replace(self.evidence, downloaded_task_key="older-1"),
            replace(self.evidence, downloaded_task_key="https://example.invalid/link"),
            *(replace(self.evidence, observed_tasks=(replace(TASK, **change),)) for change in (
                {"shop_id": ""}, {"shop_id": "宠速星宠物用品店"}, {"shop_id": "654321"},
                {"scope": "selected_products"}, {"result": "working"}, {"result": "failed"},
            )),
        )
        for index, evidence in enumerate(failures):
            with self.subTest(index=index), patch.object(Path, "open") as opener:
                with self.assertRaises(ValueError):
                    self.run_handoff(evidence)
                opener.assert_not_called()
        self.assert_unpublished()

    def test_same_window_evidence_from_another_submission_is_rejected(self):
        other = replace(TASK, key="different-submission")
        evidence = replace(self.evidence, observed_tasks=(other,), created_task_key=other.key,
                           downloaded_task_key=other.key)
        with patch.object(Path, "open") as opener:
            with self.assertRaisesRegex(ValueError, "本次新建任务"):
                self.run_handoff(evidence)
            opener.assert_not_called()
        self.assert_unpublished()

    @unittest.skipUnless(os.name == "nt", "Windows LOCALAPPDATA boundary")
    def test_windows_rejects_roots_outside_or_equal_to_local_appdata(self):
        neighbor = self.local_appdata.with_name("LocalAppData-public")
        neighbor.mkdir()
        for root in (self.local_appdata, neighbor):
            with self.subTest(root=root), patch.object(Path, "open") as opener:
                with self.assertRaisesRegex(ValueError, "LOCALAPPDATA"):
                    self.run_handoff(private_root=root)
                opener.assert_not_called()
        self.assert_unpublished()
        self.assertEqual(list(neighbor.iterdir()), [])

    def test_missing_empty_or_old_completion_is_not_replaced_by_current_clock(self):
        missing = asdict(self.evidence)
        del missing["completed_at"]
        with self.assertRaises(TypeError):
            handoff.CompletedDownloadEvidence(**missing)
        for completed_at in (None, "", "2026-12-07T23:59:59+08:00", END, "2026-12-08T01:00:01+08:00"):
            with self.subTest(completed_at=completed_at), patch.object(Path, "open") as opener:
                with self.assertRaises(ValueError):
                    self.run_handoff(replace(self.evidence, completed_at=completed_at))
                opener.assert_not_called()
        self.assert_unpublished()

    def test_same_size_different_bytes_and_other_path_are_not_the_download(self):
        other = self.partial.with_name("different.partial")
        other.write_bytes(self.payload)
        with self.assertRaisesRegex(ValueError, "绑定"):
            self.run_handoff(partial=other)
        renamed = self.partial.with_suffix(".xlsx")
        renamed.write_bytes(self.payload)
        with self.assertRaisesRegex(ValueError, "partial"):
            self.run_handoff(replace(self.evidence, partial_path=renamed), partial=renamed)
        changed = self.payload.replace(CELL, CELL.upper())
        self.partial.write_bytes(changed)
        with self.assertRaisesRegex(ValueError, "SHA-256"):
            self.run_handoff()
        self.assertEqual(self.partial.read_bytes(), changed)
        self.assert_unpublished()

    def test_invalid_xlsx_is_rejected_even_with_exact_download_digest(self):
        with BytesIO() as stream:
            with ZipFile(stream, "w") as archive:
                archive.writestr("looks-valid.txt", "not a workbook")
            text_zip = stream.getvalue()
        for data in (b"<html>not an export</html>", text_zip, self.payload[:-24],
                     self.payload.replace(CELL, CELL.upper()), xlsx(sheet=False),
                     xlsx(sheet_xml=f'<worksheet xmlns="{WS}"><sheetData>')):
            with self.subTest(size=len(data)):
                self.partial.write_bytes(data)
                with self.assertRaisesRegex(ValueError, "归档或工作簿结构"):
                    self.run_handoff(self.evidence_for(data))
                self.assert_unpublished()

    def test_validation_and_commit_failures_leave_no_consumable_bundle(self):
        for operation in ("read_receipt", "verify_delivery", "_rename"):
            def fail(*args, **kwargs):
                self.assertFalse(self.target.exists())
                raise OSError("fixture failure")

            mock = (patch.object(Path, "rename", side_effect=fail) if operation == "_rename"
                    else patch.object(handoff, operation, side_effect=fail))
            with self.subTest(operation=operation), mock, self.assertRaisesRegex(OSError, "fixture failure"):
                self.run_handoff()
            self.assert_unpublished()

    def test_receipt_chmod_failure_keeps_original_error_and_cleans_independently(self):
        original_chmod, original_unlink = Path.chmod, Path.unlink
        for blocked_unlink in (False, True):
            with self.subTest(blocked_unlink=blocked_unlink):
                failure = PermissionError("cannot make receipt read-only")
                unlinks = []
                receipt_modes = []

                def chmod(path, mode):
                    if path.name == handoff.RECEIPT_NAME:
                        receipt_modes.append(mode)
                        if mode == stat.S_IREAD:
                            raise failure
                        raise PermissionError("cannot change receipt permissions during cleanup")
                    return original_chmod(path, mode)

                def unlink(path, *args, **kwargs):
                    unlinks.append(path.name)
                    if blocked_unlink and path.name == handoff.RECEIPT_NAME:
                        raise PermissionError("cannot remove receipt")
                    return original_unlink(path, *args, **kwargs)

                with patch.object(Path, "chmod", chmod), patch.object(Path, "unlink", unlink):
                    with self.assertRaises(PermissionError) as caught:
                        self.run_handoff()
                self.assertIs(caught.exception, failure)
                self.assertEqual(unlinks[0], handoff.RECEIPT_NAME)
                self.assertEqual(unlinks.count(handoff.RECEIPT_NAME), 1)
                self.assertTrue(unlinks[1].endswith(".xlsx"))
                if not blocked_unlink:
                    self.assertEqual(receipt_modes, [stat.S_IREAD])
                    self.assertFalse(getattr(failure, "__notes__", []))
                    self.assert_unpublished()
                else:
                    self.assertEqual(receipt_modes, [stat.S_IREAD, stat.S_IREAD | stat.S_IWRITE])
                    stage, = self.private.iterdir()
                    self.assertTrue(stage.name.startswith(".pending-"))
                    self.assertEqual(list(stage.iterdir()), [stage / handoff.RECEIPT_NAME])
                    self.assertFalse(self.target.exists())
                    self.assertIn(stage.name, failure.__notes__[0])
                    self.assertIn("不得消费", failure.__notes__[0])

    def test_existing_bundle_is_not_overwritten_by_another_valid_download(self):
        paths = self.run_handoff()
        before = [(path.read_bytes(), path.stat().st_mtime_ns) for path in paths]
        new = replace(TASK, key="different-success")
        with self.assertRaises(FileExistsError):
            self.run_handoff(replace(self.evidence, observed_tasks=(new,),
                                     created_task_key=new.key, downloaded_task_key=new.key),
                             expected_task_key=new.key)
        self.assertEqual([(path.read_bytes(), path.stat().st_mtime_ns) for path in paths], before)
        self.assertEqual(list(self.private.iterdir()), [self.target])

    def test_remote_paths_rejected_even_with_matching_evidence(self):
        for path in ("//example.invalid/share/x.partial", "https://example.invalid/x.partial"):
            with self.subTest(path=path), patch.object(Path, "open") as opener:
                with self.assertRaisesRegex(ValueError, "本地"):
                    self.run_handoff(replace(self.evidence, partial_path=path), partial=path)
                opener.assert_not_called()
        self.assert_unpublished()

    def test_source_changed_during_copy_is_rejected(self):
        original = Path.open

        def open_and_touch(path, *args, **kwargs):
            if path == self.partial and touched:
                info = path.stat()
                os.utime(path, ns=(info.st_atime_ns, info.st_mtime_ns + 2_000_000_000))
            if path == self.partial:
                touched.append(True)
            return original(path, *args, **kwargs)

        touched = []
        with patch.object(Path, "open", open_and_touch), self.assertRaisesRegex(ValueError, "发生变化"):
            self.run_handoff()
        self.assert_unpublished()


if __name__ == "__main__":
    unittest.main()
