"""Read a single, independently identified merchant gallery. No merchant writes."""
from datetime import datetime, timezone
from email.utils import format_datetime, parsedate_to_datetime
from hashlib import sha256
from io import BytesIO
import re
import subprocess

from PIL import Image


# Never pass page URLs, signed links, cookies, redirects or login data to curl.
PUBLIC_IMAGE = re.compile(
    r"https?://(?:p[01]|img)\.meituan\.net/[a-zA-Z0-9_-]{1,64}/[a-f0-9]{32}[0-9]{1,10}\.(?:jpg|jpeg|png|webp)"
)
MAX_BYTES = 8 * 1024 * 1024


def http_date(text):
    if not isinstance(text, str) or not text or len(text) > 32:
        return ""
    try:
        stamp = parsedate_to_datetime(text)
        if stamp.tzinfo == timezone.utc and stamp <= datetime.now(timezone.utc):
            canonical = format_datetime(stamp, usegmt=True)
            if text in (canonical, format_datetime(stamp)):
                return canonical
    except (ValueError, TypeError, OverflowError):
        pass
    return ""


def public_get(url, since):
    if not PUBLIC_IMAGE.fullmatch(url) or not url.startswith("https://"):
        raise ValueError("不支持的展示图来源。")
    args = ["curl", "-q", "-s", "--max-time", "15", "--max-filesize", str(MAX_BYTES),
            "--proto", "=https", "--write-out", "\n%{http_code}\n%{content_type}\n%header{last-modified}"]
    if http_date(since):
        args.extend(["-H", "If-Modified-Since: " + http_date(since)])
    result = subprocess.run([*args, "--config", "-"], input=f'url = "{url}"\n'.encode("ascii"),
                            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=20)
    if result.returncode:
        raise OSError("展示图请求失败，保留旧组待重试。")
    raw, status, mime, modified = result.stdout.rsplit(b"\n", 3)
    return int(status), mime.decode("ascii"), modified.decode("ascii"), raw


def validate(raw):
    if not 0 < len(raw) <= MAX_BYTES:
        raise ValueError("展示图大小异常。")
    with Image.open(BytesIO(raw)) as image:
        if (image.format not in {"JPEG", "PNG", "WEBP"} or image.width * image.height > 24_000_000
                or getattr(image, "n_frames", 1) != 1):
            raise ValueError("展示图格式异常。")
        image.load()


def read_gallery(links, previous, lookup, save, *, get=public_get, checked=None):
    """Return ordered content versions only after every slot succeeds.

    lookup(digest) -> bytes or None. save(digest, bytes) stages verified blobs,
    never publishes. Keep the previous index on any error or incomplete read.
    """
    if (not isinstance(links, list) or not 1 <= len(links) <= 10
            or any(not isinstance(u, str) or not PUBLIC_IMAGE.fullmatch(u) for u in links)):
        raise ValueError("缺少完整合规的展示图来源，不能清空或替换。")
    index, versions = {}, []
    reused = transferred = 0
    for link in links:
        url = link.replace("http://", "https://", 1)
        key = sha256(url.encode("ascii")).hexdigest()
        if checked and key in checked:
            # Valid only for resources already verified in this same batch.
            index[key] = checked[key]
        if key not in index:
            old = previous.get(key, {})
            fingerprint = old.get("sha256", "")
            since = http_date(old.get("modified"))
            if not re.fullmatch("[a-f0-9]{64}", fingerprint):
                since = ""
            if since:
                cached = lookup(fingerprint)
                if not cached or len(cached) > MAX_BYTES or sha256(cached).hexdigest() != fingerprint:
                    since = ""
                del cached
            status, mime, modified, raw = get(url, since)
            if status == 304 and since and not raw:
                cached = lookup(fingerprint)
                if not cached or sha256(cached).hexdigest() != fingerprint:
                    raise ValueError("复用图片在请求期间发生变化。")
                save(fingerprint, cached)
                reused += 1
                modified = since
            elif status == 200 and mime.split(";")[0].lower() in {"image/jpeg", "image/png", "image/webp"}:
                validate(raw)
                fingerprint = sha256(raw).hexdigest()
                save(fingerprint, raw)
                transferred += len(raw)
            else:
                raise ValueError("展示图响应异常，保留旧组待重试。")
            index[key] = {"sha256": fingerprint, "modified": http_date(modified)}
        versions.append(index[key]["sha256"])
    return {"versions": versions, "index": index, "notModified": reused, "bodyBytes": transferred}

