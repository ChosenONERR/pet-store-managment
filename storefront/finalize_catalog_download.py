"""Internal local handoff; no CLI, network, or platform evidence adapter."""

from dataclasses import dataclass
from datetime import datetime, timezone
from hashlib import sha256
import json
import os
from pathlib import Path
import posixpath
import re
import stat
from tempfile import mkdtemp
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZIP_DEFLATED, ZIP_STORED, ZipFile
from zlib import error as ZlibError

from verify_catalog_delivery import (
    HEX_SHA256, SHOP_ID, batch_day, file_id, local_path, read_receipt, utc_timestamp,
    verify_delivery,
)


RECEIPT_NAME = "receipt.json"
TASK_KEY = re.compile(r"[A-Za-z0-9_-]{1,128}")
MAX_DOWNLOAD = 64 * 1024**2
MAX_UNCOMPRESSED = 256 * 1024**2
MAIN_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
OFFICE_REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
PACKAGE_REL = "http://schemas.openxmlformats.org/package/2006/relationships"
CONTENT_TYPES = "http://schemas.openxmlformats.org/package/2006/content-types"


@dataclass(frozen=True, slots=True)
class ObservedTask:
    key: str
    shop_id: str
    scope: str
    result: str


@dataclass(frozen=True, slots=True)
class CompletedDownloadEvidence:
    """Trusted adapter output, not a user-input format or proof of its own origin.

    The adapter must capture all task keys before creation and a complete task
    observation for this run. Creation and download must both be correlated to
    the stable platform task key. Size, digest, and completion time come from
    the completed transfer, not from reopening or re-dating an older file.
    """

    batch_date: str
    before_task_keys: frozenset[str]
    observed_tasks: tuple[ObservedTask, ...]
    created_task_key: str
    downloaded_task_key: str
    partial_path: Path
    size_bytes: int
    sha256: str
    completed_at: str


def _check_evidence(evidence, shop_id, day, expected_task_key):
    if type(evidence) is not CompletedDownloadEvidence or evidence.batch_date != day:
        raise ValueError("缺少可信下载端的本批证据。")
    if (type(evidence.before_task_keys) is not frozenset
            or type(evidence.observed_tasks) is not tuple
            or any(type(task) is not ObservedTask for task in evidence.observed_tasks)):
        raise ValueError("缺少本次任务的前后观测。")
    keys = [task.key for task in evidence.observed_tasks]
    if any(not isinstance(key, str) or not TASK_KEY.fullmatch(key) for key in (
        *evidence.before_task_keys, *keys, evidence.created_task_key, evidence.downloaded_task_key,
    )) or len(set(keys)) != len(keys):
        raise ValueError("缺少明确且唯一的平台任务键。")
    new = [task for task in evidence.observed_tasks if task.key not in evidence.before_task_keys]
    if (len(new) != 1 or new[0].key != expected_task_key
            or evidence.created_task_key != expected_task_key
            or evidence.downloaded_task_key != expected_task_key):
        raise ValueError("无法将下载唯一绑定到本次新建任务。")
    task = new[0]
    if (task.shop_id, task.scope, task.result) != (shop_id, "all_products", "completed"):
        raise ValueError("仅接受同一数字门店且已成功的全量导出。")
    if (type(evidence.size_bytes) is not int or not 0 < evidence.size_bytes <= MAX_DOWNLOAD
            or not isinstance(evidence.sha256, str) or not HEX_SHA256.fullmatch(evidence.sha256)):
        raise ValueError("缺少有效的本次下载字节证据。")
    return sha256(f"catalog-task-v1\0{shop_id}\0{task.key}".encode("ascii")).hexdigest()


def _local_absolute(value):
    path = local_path(value)
    if not path.is_absolute() or ".." in path.parts:
        raise ValueError("仅接受明确的本地绝对路径。")
    if os.name == "nt":
        from ctypes import windll

        if (any(":" in part or part.endswith((".", " ")) for part in path.parts[1:])
                or windll.kernel32.GetDriveTypeW(str(path.anchor)) != 3):  # DRIVE_FIXED
            raise ValueError("仅接受本机固定磁盘路径。")
    return path


def _unaliased_stat(path):
    for part in (*reversed(path.parents), path):
        info = part.lstat()
        if (stat.S_ISLNK(info.st_mode)
                or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT):
            raise ValueError("不接受符号链接或重解析路径。")
    return info


def _sync(stream):
    stream.flush()
    os.fsync(stream.fileno())


def _copy_verified(partial, export, evidence):
    if not stat.S_ISREG(_unaliased_stat(partial).st_mode):
        raise ValueError("下载半成品必须为常规文件。")
    digest = sha256()
    size = 0
    with partial.open("rb") as source, export.open("xb") as target:
        before = os.fstat(source.fileno())
        if not stat.S_ISREG(before.st_mode) or before.st_size != evidence.size_bytes:
            raise ValueError("半成品大小或类型与本次下载不符。")
        while chunk := source.read(1024 * 1024):
            size += len(chunk)
            if size > evidence.size_bytes:
                raise ValueError("下载半成品在复制时发生变化。")
            digest.update(chunk)
            target.write(chunk)
        after = os.fstat(source.fileno())
        _unaliased_stat(partial)
        with partial.open("rb") as named:
            current = os.fstat(named.fileno())
        if file_id(before) != file_id(after) or file_id(after) != file_id(current):
            raise ValueError("下载半成品在复制时发生变化。")
        if size != evidence.size_bytes or digest.hexdigest() != evidence.sha256:
            raise ValueError("半成品字节与本次下载的 SHA-256 或大小不符。")
        _sync(target)


def _relationships(archive, name):
    root = ET.fromstring(archive.read(name))
    if root.tag != f"{{{PACKAGE_REL}}}Relationships":
        raise ValueError
    records = root.findall(f"{{{PACKAGE_REL}}}Relationship")
    result = {record.attrib["Id"]: record.attrib for record in records}
    if len(result) != len(records):
        raise ValueError
    return result


def _part_target(record, base, kind):
    target = record["Target"]
    if (record.get("TargetMode", "Internal") != "Internal"
            or record.get("Type") != f"{OFFICE_REL}/{kind}"
            or any(char in target for char in ("\\", ":", "?", "#", "%"))
            or target.startswith("//")):
        raise ValueError
    return posixpath.normpath(posixpath.join(base, target)).lstrip("/")


def _check_xlsx_structure(path):
    """Check archive CRCs and workbook structure, not the catalog rows."""
    try:
        with path.open("rb") as stream:
            if stream.read(4) != b"PK\x03\x04":
                raise ValueError
            with ZipFile(stream) as archive:
                entries = archive.infolist()
                member_names = {entry.filename for entry in entries}
                if (len(entries) > 4096 or len(member_names) != len(entries)
                        or sum(entry.file_size for entry in entries) > MAX_UNCOMPRESSED
                        or any(entry.flag_bits & 1 or entry.compress_type not in (ZIP_STORED, ZIP_DEFLATED)
                               for entry in entries) or archive.testzip() is not None):
                    raise ValueError
                _check_workbook(archive)
    except (BadZipFile, ET.ParseError, EOFError, KeyError, ValueError, ZlibError):
        raise ValueError("商品 XLSX 的归档或工作簿结构校验失败。") from None


def _check_workbook(archive):
    manifest = ET.fromstring(archive.read("[Content_Types].xml"))
    if manifest.tag != f"{{{CONTENT_TYPES}}}Types":
        raise ValueError
    overrides = manifest.findall(f"{{{CONTENT_TYPES}}}Override")
    types = {node.attrib["PartName"]: node.attrib["ContentType"] for node in overrides}
    if len(types) != len(overrides):
        raise ValueError
    workbook_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"
    worksheet_type = "application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"
    office = [value for value in _relationships(archive, "_rels/.rels").values()
              if value.get("Type") == f"{OFFICE_REL}/officeDocument"]
    if (len(office) != 1 or _part_target(office[0], "", "officeDocument") != "xl/workbook.xml"
            or types.get("/xl/workbook.xml") != workbook_type):
        raise ValueError
    workbook = ET.fromstring(archive.read("xl/workbook.xml"))
    sheets = workbook.findall(f"{{{MAIN_NS}}}sheets/{{{MAIN_NS}}}sheet")
    names = [sheet.attrib["name"] for sheet in sheets]
    if (workbook.tag != f"{{{MAIN_NS}}}workbook" or "商品下载" not in names
            or len({name.casefold() for name in names}) != len(names)):
        raise ValueError
    relations = _relationships(archive, "xl/_rels/workbook.xml.rels")
    paths = set()
    for sheet in sheets:
        part = _part_target(relations[sheet.attrib[f"{{{OFFICE_REL}}}id"]], "xl", "worksheet")
        if part in paths or types.get(f"/{part}") != worksheet_type:
            raise ValueError
        paths.add(part)
        with archive.open(part) as sheet_stream:
            for _, node in ET.iterparse(sheet_stream):
                root = node.tag  # The last end event is the document root.
                node.clear()
            if root != f"{{{MAIN_NS}}}worksheet":
                raise ValueError


def finalize_catalog_download(partial, *, read_trusted_download, private_root, shop_id,
                              expected_task_key, expected_day, window_start, window_end, clock=None):
    """Return (export_path, receipt_path) from one same-filesystem directory commit.

    Read-only with respect to the source. The separately bound, in-process
    adapter and clock are trusted code, not callbacks selected by end users.
    The caller obtains expected_task_key separately from this run's submission
    receipt, never from the download evidence. The pre-existing root must have
    a private ACL and no other writer except this downloader; on Windows it must
    be under the current account's LOCALAPPDATA. Consumers use only returned
    paths or the exact catalog-{shop_id}-{day} directory, never .pending-*.
    The independent catalog-row preflight is still required after handoff.
    Not a signature scheme: a caller who controls the adapter is already trusted.
    """
    day = batch_day(expected_day).isoformat()
    if not isinstance(shop_id, str) or not SHOP_ID.fullmatch(shop_id):
        raise ValueError("预期门店 ID 无效。")
    if not isinstance(expected_task_key, str) or not TASK_KEY.fullmatch(expected_task_key):
        raise ValueError("缺少独立提交回执给出的本次任务键。")
    start, end = map(utc_timestamp, (window_start, window_end))
    if start >= end:
        raise ValueError("可信接受时间窗的开始必须早于结束。")
    evidence = read_trusted_download()
    task_fingerprint = _check_evidence(evidence, shop_id, day, expected_task_key)
    now = clock() if clock is not None else datetime.now(timezone.utc)
    if not isinstance(now, datetime) or now.utcoffset() is None:
        raise ValueError("下载端时钟必须返回带时区的时间。")
    observed_at = now.astimezone(timezone.utc).isoformat()
    completed_at = utc_timestamp(evidence.completed_at)
    if not start <= completed_at < end or completed_at > utc_timestamp(observed_at):
        raise ValueError("下载成功时间不在本批接受窗口内，或晚于校验时间。")
    source = _local_absolute(partial)
    if source.suffix != ".partial" or source != _local_absolute(evidence.partial_path):
        raise ValueError("只接受可信下载端绑定的本次 .partial 文件。")
    root = _local_absolute(private_root)
    if os.name == "nt":
        local_appdata = os.environ.get("LOCALAPPDATA")
        if not local_appdata or _local_absolute(local_appdata) not in root.parents:
            raise ValueError("交付根目录必须位于当前账户 LOCALAPPDATA 的子目录内。")
    info = _unaliased_stat(root)
    if not stat.S_ISDIR(info.st_mode) or (os.name != "nt" and (
        info.st_uid != os.getuid() or info.st_mode & 0o077
    )):
        raise ValueError("交付根目录必须是调用方预置的私有目录。")
    final = root / f"catalog-{shop_id}-{day}"
    if os.path.lexists(final):
        raise FileExistsError("同店同日交付路径已存在，不覆盖。")
    filename = f"{day} 美团导出商品库存情况.xlsx"
    result = final / filename, final / RECEIPT_NAME
    stage = Path(mkdtemp(prefix=".pending-", dir=root))
    export, receipt_path = stage / filename, stage / RECEIPT_NAME
    try:
        _copy_verified(source, export, evidence)
        _check_xlsx_structure(export)
        receipt = {
            "version": 1, "shop_id": shop_id, "batch_date": day, "scope": "all_products",
            "source": "new_export", "result": "completed", "completed_at": completed_at.isoformat(),
            "task_fingerprint": task_fingerprint, "filename": filename,
            "size_bytes": evidence.size_bytes, "sha256": evidence.sha256,
        }
        with receipt_path.open("xb") as stream:
            stream.write(json.dumps(receipt, ensure_ascii=False, sort_keys=True).encode("utf-8"))
            _sync(stream)
        verify_delivery(read_receipt(receipt_path), export, shop_id=shop_id, expected_day=day,
                        window_start=window_start, window_end=window_end, observed_at=observed_at)
        for path in (export, receipt_path):
            path.chmod(stat.S_IREAD)
        # Windows rename is no-replace; POSIX also refuses a nonempty directory
        # from a concurrent successful commit. Never use replace() here.
        if os.path.lexists(final):
            raise FileExistsError("同店同日交付路径已存在，不覆盖。")
        stage.rename(final)
    except BaseException as failure:
        # Only clean artifacts created in this invocation, never the source or prior bundles.
        cleanup_failed = False
        for path in (receipt_path, export):
            try:
                try:
                    path.unlink(missing_ok=True)
                except PermissionError:
                    path.chmod(stat.S_IREAD | stat.S_IWRITE)
                    path.unlink(missing_ok=True)
            except FileNotFoundError:
                pass
            except OSError:
                cleanup_failed = True
        try:
            stage.rmdir()
        except FileNotFoundError:
            pass
        except OSError:
            cleanup_failed = True
        if cleanup_failed:
            failure.add_note(f"私有暂存 {stage.name} 可能有残留；.pending-* 永远不得消费为成功交付。")
        raise
    return result
