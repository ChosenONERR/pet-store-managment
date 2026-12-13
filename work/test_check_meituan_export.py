"""Offline checks for existing-file comparison, not download receipts."""
from hashlib import sha256
from types import SimpleNamespace
from unittest import TestCase, main
from unittest.mock import patch

from check_meituan_export import match_history, remote_hash


class ExportTest(TestCase):
    def test_only_exact_bytes_match_even_when_lengths_equal(self):
        rows = [{"id": "1000000000000000001", "time": "00:04:29", "href": "a"},
                {"id": "1000000000000000002", "time": "00:04:50", "href": "b"}]
        fetch = lambda key: sha256(key.encode()).hexdigest()
        result, key = match_history(rows, fetch("b"), fetch)
        self.assertEqual(result["uniqueTime"], "00:04:50")
        self.assertFalse(result["deliveryVerified"])
        self.assertIsNone(match_history(rows, "same", lambda _: "same")[1])
        self.assertIsNone(match_history(rows, "missing", fetch)[1])
        rows[0]["time"] = rows[1]["time"]
        self.assertEqual(match_history(rows, fetch("b"), fetch)[1], key)
        self.assertNotEqual(match_history(rows, fetch("a"), fetch)[1], key)
        self.assertRaises(ValueError, match_history, rows * 2, "same", fetch)

    @patch("check_meituan_export.subprocess.run")
    def test_files_are_private_and_restricted(self, run):
        url = "https://s3plus.sankuai.com/path/file.xlsx"
        for other in (url.replace("https:", "http:"), url.replace("com/", "com.invalid/"),
                      url + '?bad="', url + "?a\nb"):
            self.assertRaises(ValueError, remote_hash, other)
        run.assert_not_called()
        for data in (b"PK\x03\x04\n302", b"error\n200"):
            run.return_value = SimpleNamespace(returncode=0, stdout=data)
            self.assertRaises(ValueError, remote_hash, url)
        raw = b"PK\x03\x04test"
        run.return_value = SimpleNamespace(returncode=0, stdout=raw + b"\n200")
        self.assertEqual(remote_hash(url), sha256(raw).hexdigest())
        self.assertNotIn(url, str(run.call_args.args))


if __name__ == "__main__":
    main()

