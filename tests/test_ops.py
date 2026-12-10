import argparse
import io
import json
import os
import sqlite3
import tempfile
import unittest
from contextlib import closing, redirect_stdout
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from urllib.error import HTTPError, URLError
from unittest.mock import patch

from backup_orders import create_backup
from check_ops import check_backup, check_disk, check_queue, check_readiness, local_endpoint, main
from server import initialize_database


NOW = datetime(2026, 1, 1, tzinfo=timezone.utc).timestamp()
ENDPOINT = "http://127.0.0.1:8000/health/ready"


class OpsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="takeout-ops-")
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        self.database = root / "orders.sqlite3"
        self.backups = root / "backups"
        initialize_database(self.database)

    def create_order(self, status, minutes_ago):
        stamp = datetime.fromtimestamp(NOW - minutes_ago * 60, tz=timezone.utc).isoformat()
        with closing(sqlite3.connect(self.database)) as connection, connection:
            connection.execute("""
                INSERT INTO orders (request_id, request_payload, lookup_token, items_json, note,
                                    total_cents, status, created_at, updated_at)
                VALUES (hex(randomblob(16)), 'demo', hex(randomblob(16)), '[]', 'private test note',
                        0, ?, ?, ?)
            """, (status, stamp, stamp))

    def make_backup(self, name="orders.sqlite3", minutes_ago=30):
        path = self.backups / name
        create_backup(self.database, path)
        mtime = NOW - minutes_ago * 60
        os.utime(path, (mtime, mtime))
        return path

    def test_probe_url_accepts_only_literal_loopback(self):
        self.assertEqual(local_endpoint("http://127.0.0.1:8000/"), ENDPOINT)
        self.assertEqual(local_endpoint("http://[::1]:8000"), "http://[::1]:8000/health/ready")
        for url in (
            "http://localhost", "http://example.org", "https://127.0.0.1",
            "http://account:credential@127.0.0.1", "http://127.0.0.1:99999",
            "http://127.0.0.1/path", "http://127.0.0.1/?arg=value",
        ):
            with self.subTest(url=url), self.assertRaises(argparse.ArgumentTypeError):
                local_endpoint(url)

    def test_readiness_reports_redirect_status_and_network_error(self):
        with patch("check_ops.build_opener") as build:
            opener = build.return_value
            response = opener.open.return_value.__enter__.return_value
            response.status = 200
            response.read.return_value = b'{"status":"ok"}'
            self.assertTrue(check_readiness(ENDPOINT, 2).ok)
            opener.open.assert_called_once_with(ENDPOINT, timeout=2)
            proxy, redirect = build.call_args.args
            self.assertEqual(proxy.proxies, {})
            self.assertIsNone(redirect.redirect_request(None, None, 302, "", {}, "http://example.org"))

            response.read.return_value = b"not JSON"
            self.assertFalse(check_readiness(ENDPOINT, 2).ok)
            for status in (302, 503):
                opener.open.side_effect = HTTPError(ENDPOINT, status, "error", None, None)
                result = check_readiness(ENDPOINT, 2)
                self.assertFalse(result.ok)
                self.assertIn(str(status), result.message)
            opener.open.side_effect = URLError("test connection failed")
            self.assertFalse(check_readiness(ENDPOINT, 2).ok)

    def test_pending_queue_counts_only_pending_and_uses_oldest(self):
        self.create_order("completed", 80)
        self.assertTrue(check_queue(self.database, 15, 2, now=NOW).ok)
        self.create_order("pending", 18)
        self.create_order("pending", 5)
        aged = check_queue(self.database, 15, 2, now=NOW)
        self.assertFalse(aged.ok)
        self.assertIn("共 2 单", aged.message)
        self.assertIn("18.0 分钟", aged.message)
        self.assertTrue(check_queue(self.database, 20, 2, now=NOW).ok)

    def test_pending_queue_with_missing_database_does_not_create_file(self):
        missing = self.database.with_name("missing.sqlite3")
        self.assertFalse(check_queue(missing, 15, 2, now=NOW).ok)
        self.assertFalse(missing.exists())

    def test_low_free_disk(self):
        with patch("check_ops.shutil.disk_usage", return_value=SimpleNamespace(free=256 * 1024 ** 2)):
            self.assertFalse(check_disk(self.database, 1024).ok)
            self.assertTrue(check_disk(self.database, 200).ok)

    def test_backup_is_absent_fresh_or_stale_by_file_age(self):
        self.assertFalse(check_backup(self.backups, self.database, 60, 2, now=NOW).ok)
        self.assertFalse(check_backup(self.database.parent, self.database, 60, 2, now=NOW).ok)
        self.make_backup(minutes_ago=60)
        self.assertTrue(check_backup(self.backups, self.database, 60, 2, now=NOW).ok)
        stale = check_backup(self.backups, self.database, 60, 2, now=NOW + 60)
        self.assertFalse(stale.ok)
        self.assertIn("61.0 分钟", stale.message)

    def test_invalid_latest_backup_is_reported_even_with_older_copy(self):
        self.make_backup("older.sqlite3", minutes_ago=30)
        latest = self.backups / "latest.sqlite3"
        latest.write_bytes(b"corrupt snapshot")
        os.utime(latest, (NOW - 300, NOW - 300))
        result = check_backup(self.backups, self.database, 60, 2, now=NOW)
        self.assertFalse(result.ok)
        self.assertIn("校验最新备份", result.message)

    def test_cli_json_and_exit_code_when_health_check_changes(self):
        self.create_order("pending", 5)
        self.make_backup()
        args = [
            "--base-url", "http://127.0.0.1:8000", "--db", str(self.database),
            "--backups", str(self.backups), "--min-free-mib", "0", "--json",
        ]
        with patch("check_ops.time.time", return_value=NOW), patch("check_ops.build_opener") as build:
            response = build.return_value.open.return_value.__enter__.return_value
            response.status = 200
            response.read.return_value = b'{"status":"ok"}'
            with redirect_stdout(io.StringIO()) as output:
                self.assertEqual(main(args), 0)
            payload = json.loads(output.getvalue())
            self.assertTrue(payload["ok"])
            self.assertEqual(len(payload["checks"]), 4)
            self.assertNotIn("private test note", output.getvalue())

            response.status = 503
            with redirect_stdout(io.StringIO()) as output:
                self.assertEqual(main(args), 1)
            self.assertFalse(json.loads(output.getvalue())["ok"])


if __name__ == "__main__":
    unittest.main()
