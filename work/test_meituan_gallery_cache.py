"""Offline response fixtures, no merchant session."""
from hashlib import sha256
from io import BytesIO
from unittest import TestCase, main

from PIL import Image

from meituan_gallery_cache import http_date, read_gallery


A = "http://p0.meituan.net/pet/" + "a" * 32 + "123.jpg"
B = A.replace("p0.", "p1.")
DATE = "Mon, 21 Sep 2026 04:03:31 GMT"


def picture(color):
    stream = BytesIO()
    Image.new("RGB", (2, 3), color).save(stream, "JPEG")
    return stream.getvalue()


class GalleryTest(TestCase):
    def setUp(self):
        self.files = {}
        self.calls = []
        self.red, self.blue = picture("red"), picture("blue")

    def run_read(self, links, old=None, get=None):
        def fetch(url, since):
            self.calls.append((url, since))
            if since:
                return 304, "", "", b""
            return 200, "image/jpeg", DATE, self.red if "p0." in url else self.blue
        return read_gallery(links, old or {}, self.files.get, self.files.__setitem__, get=get or fetch)

    def test_reorder_dedup_and_revalidate(self):
        first = self.run_read([A, B, A])
        self.assertEqual(len(self.calls), 2)
        self.assertTrue(all(url.startswith("https://") for url, _ in self.calls))
        again = self.run_read([B, A], first["index"])
        self.assertEqual(again["versions"], first["versions"][1:])
        self.assertEqual((again["bodyBytes"], again["notModified"]), (0, 2))
        self.assertNotIn("meituan", str(again))

    def test_bad_cache_and_server_replacement(self):
        first = self.run_read([A])
        self.files[first["versions"][0]] = b"broken"
        self.assertEqual(self.run_read([A], first["index"])["bodyBytes"], len(self.red))
        update = self.run_read([A], first["index"], lambda *_: (200, "image/jpeg", DATE, self.blue))
        self.assertEqual(update["versions"], [sha256(self.blue).hexdigest()])
        self.assertNotEqual(first["versions"], update["versions"])

    def test_untrustworthy_time(self):
        self.assertEqual(http_date(DATE.replace("GMT", "+0000")), DATE)
        for value in ("", "Thu, 01 Jan 2099 00:00:00 GMT", DATE + "\nX: test", "not a date"):
            self.assertEqual(http_date(value), "")

    def test_reject_wrong_host_partial_or_invalid_response(self):
        for links in ([], [A] * 11, [A, B + "?private=1"], [A.replace("meituan.net", "other.net")]):
            with self.assertRaises(ValueError):
                self.run_read(links)
        self.assertFalse(self.calls)
        for response in ((304, "", "", b""), (302, "", "", b""), (200, "image/jpeg", "", b"invalid")):
            with self.assertRaises((ValueError, OSError)):
                self.run_read([A], get=lambda *_: response)


if __name__ == "__main__":
    main()
