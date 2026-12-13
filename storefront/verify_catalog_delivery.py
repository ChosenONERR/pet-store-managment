"""Check a trusted local download receipt against its claimed export; never publish."""

from argparse import ArgumentParser
from datetime import date, datetime, timezone
from hashlib import file_digest
import json
import os
from pathlib import Path
import re
from stat import S_ISREG


RECEIPT_LIMIT = 8192
FIELDS = {
    "version", "shop_id", "batch_date", "scope", "source", "result", "completed_at",
    "task_fingerprint", "filename", "size_bytes", "sha256",
}
HEX_SHA256 = re.compile(r"[0-9a-f]{64}")
SHOP_ID = re.compile(r"[0-9]{1,32}")
ISO_TIMESTAMP = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})")


def unique_fields(pairs):
    record = {}
    for key, value in pairs:
        if key in record:
            raise ValueError("下载凭证含重复字段。")
        record[key] = value
    return record


def utc_timestamp(value):
    if not isinstance(value, str) or not ISO_TIMESTAMP.fullmatch(value):
        raise ValueError("时间必须是带时区的 ISO 8601 时间。")
    try:
        return datetime.fromisoformat(value).astimezone(timezone.utc)
    except (ValueError, OverflowError):
        raise ValueError("下载或校验时间无效。") from None


def batch_day(value):
    if not isinstance(value, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
        raise ValueError("批次日期必须为 YYYY-MM-DD。")
    try:
        return date.fromisoformat(value)
    except ValueError:
        raise ValueError("批次日期无效。") from None


def local_path(value):
    if re.match(r"^[\\/]{2}", str(value)):
        raise ValueError("只接受明确的本地文件，不接受 UNC、设备路径或远程地址。")
    path = Path(value)
    if "://" in str(value):
        raise ValueError("只接受本地文件。")
    return path


def read_receipt(path):
    with local_path(path).open("rb") as stream:
        payload = stream.read(RECEIPT_LIMIT + 1)
    if not payload or len(payload) > RECEIPT_LIMIT:
        raise ValueError("下载凭证为空或超过大小限制。")
    try:
        return json.loads(payload.decode("utf-8"), object_pairs_hook=unique_fields)
    except (UnicodeError, json.JSONDecodeError, RecursionError):
        raise ValueError("下载凭证不是可读取的 UTF-8 JSON。") from None


def file_id(info):
    return info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns


def export_fingerprint(export, expected_size):
    with export.open("rb") as stream:
        before = os.fstat(stream.fileno())
        if not S_ISREG(before.st_mode) or before.st_size != expected_size:
            raise ValueError("正式文件大小或文件类型与凭证不符。")
        digest = file_digest(stream, "sha256").hexdigest()
        after = os.fstat(stream.fileno())
        # On Windows Path.stat().st_ctime_ns describes creation, while fstat may report
        # metadata change time. Compare open handles using the same system interface.
        with export.open("rb") as current:
            named = os.fstat(current.fileno())
    if file_id(before) != file_id(after) or file_id(after) != file_id(named):
        raise ValueError("校验期间正式文件发生变化；请等下载完成后重试。")
    return digest


def verify_delivery(receipt, export, *, shop_id, expected_day, window_start, window_end, observed_at):
    """Validate binding, not provenance: only a trusted downloader may supply this receipt."""
    if not isinstance(shop_id, str) or not SHOP_ID.fullmatch(shop_id):
        raise ValueError("预期门店 ID 无效。")
    day = batch_day(expected_day)
    start, end, now = map(utc_timestamp, (window_start, window_end, observed_at))
    if start >= end:
        raise ValueError("可信接受时间窗的开始必须早于结束。")
    if not isinstance(receipt, dict) or set(receipt) != FIELDS or type(receipt["version"]) is not int or receipt["version"] != 1:
        raise ValueError("下载凭证字段或版本不符合 v1 约定。")
    if receipt["shop_id"] != shop_id or receipt["batch_date"] != day.isoformat():
        raise ValueError("凭证门店或业务日期不匹配。")
    if (receipt["scope"], receipt["source"], receipt["result"]) != ("all_products", "new_export", "completed"):
        raise ValueError("仅接受已成功完成的本次全量导出；旧文件回退、外部提供或未完成不通过。")
    completed = utc_timestamp(receipt["completed_at"])
    if not start <= completed < end or completed > now:
        raise ValueError("下载成功时间不在本批接受窗口内，或晚于校验时间。")
    if any(not isinstance(receipt[k], str) or not HEX_SHA256.fullmatch(receipt[k])
           for k in ("task_fingerprint", "sha256")):
        raise ValueError("任务指纹或文件 SHA-256 的格式无效。")
    if type(receipt["size_bytes"]) is not int or receipt["size_bytes"] <= 0:
        raise ValueError("凭证未记录有效的文件字节数。")
    filename = f"{day.isoformat()} 美团导出商品库存情况.xlsx"
    path = local_path(export)
    if receipt["filename"] != filename or path.name != filename:
        raise ValueError("文件不是该批正式导出（不接受临时文件、错日期或别名）。")
    if path.is_symlink():
        raise ValueError("正式导出必须是常规文件，不接受符号链接。")
    if export_fingerprint(path, receipt["size_bytes"]) != receipt["sha256"]:
        raise ValueError("正式文件 SHA-256 与成功凭证不符。")
    return day


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("receipt", help="可信下载端提供的本地 JSON 凭证")
    parser.add_argument("export", help="已完成下载的本地 XLSX")
    for arg in ("shop-id", "batch-date", "window-start", "window-end"):
        parser.add_argument(f"--{arg}", required=True)
    args = parser.parse_args()
    try:
        day = verify_delivery(
            read_receipt(args.receipt), args.export, shop_id=args.shop_id, expected_day=args.batch_date,
            window_start=args.window_start, window_end=args.window_end,
            observed_at=datetime.now(timezone.utc).isoformat(),
        )
    except OSError:
        parser.exit(1, "交付校验报停：未能读取本地凭证或正式文件。\n")
    except ValueError as exc:
        parser.exit(1, f"交付校验报停：{exc}\n")
    print(f"{day} 本地交付绑定通过，可继续原表预检。这不证明凭证来源，也不授权发布。")


if __name__ == "__main__":
    main()
