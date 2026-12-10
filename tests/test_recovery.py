import secrets
import shutil
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path
from unittest import mock

from fastapi import Request, Response

from backup_orders import create_backup, require_orders_schema
from server import OrderInput, StatusInput, create_app, initialize_database


def endpoint(app, method, path):
    return next(route.endpoint for route in app.routes
                if getattr(route, "path", None) == path and method in getattr(route, "methods", set()))


class RecoveryTest(unittest.TestCase):
    def test_restore_live_wal_snapshot_preserves_order_and_replay(self):
        with tempfile.TemporaryDirectory(prefix="takeout-recovery-") as directory:
            source = Path(directory) / "live orders.sqlite3"
            backup = Path(directory) / "恢复演练" / "snapshot.sqlite3"
            order = OrderInput.model_validate({
                "request_id": secrets.token_hex(32),
                "items": [{"menu_id": "chicken-rice", "quantity": 2}],
                "note": "恢复演练",
                "contact": {"name": "测试员", "phone": "13800001234", "address": "示例路1号"},
            })
            with closing(sqlite3.connect(source)) as reader:
                self.assertEqual(reader.execute("PRAGMA journal_mode = WAL").fetchone(), ("wal",))
                initialize_database(source)
                app = create_app(source, "test-staff", secrets.token_urlsafe(18))
                reader.execute("BEGIN")
                self.assertEqual(reader.execute("SELECT COUNT(*) FROM orders").fetchone(), (0,))
                submit = endpoint(app, "POST", "/api/orders")
                created = submit(order, Response(status_code=201))
                update = endpoint(app, "POST", "/api/staff/orders/{order_id}/status")
                update(1, StatusInput(status="accepted"))

                self.assertEqual(reader.execute("SELECT COUNT(*) FROM orders").fetchone(), (0,))
                self.assertGreater(source.with_name(f"{source.name}-wal").stat().st_size, 0)
                create_backup(source, backup)
                self.assertEqual(list(backup.parent.iterdir()), [backup])
                update(1, StatusInput(status="completed"))

            restored_db = Path(directory) / "restored.sqlite3"
            shutil.copyfile(backup, restored_db)
            initialize_database(restored_db)
            restored = create_app(restored_db, "test-staff", secrets.token_urlsafe(18))
            number = created["order_number"]
            auth = f"Bearer {created['lookup_token']}".encode("ascii")
            request = Request({"type": "http", "headers": [(b"authorization", auth)]})
            view = endpoint(restored, "GET", "/api/orders/{order_number}")
            self.assertEqual(view(number, request)["status"], "accepted")

            response = Response(status_code=201)
            submit = endpoint(restored, "POST", "/api/orders")
            replay = submit(order, response)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(replay["order_number"], number)
            self.assertEqual(replay["lookup_token"], created["lookup_token"])
            self.assertEqual(replay["total_cents"], created["total_cents"])
            self.assertEqual(replay["status"], "accepted")
            inspect = endpoint(restored, "GET", "/api/staff/orders")
            orders = inspect()
            self.assertEqual(len(orders), 1)
            self.assertEqual(orders[0]["contact"], order.contact.model_dump())
            self.assertEqual(orders[0]["note"], order.note)

    def test_reject_invalid_source_and_existing_target_without_leaking_temp(self):
        with tempfile.TemporaryDirectory(prefix="takeout-backup-") as directory:
            root = Path(directory)
            source = root / "live.sqlite3"
            destination = root / "backup.sqlite3"
            with self.assertRaises(FileNotFoundError):
                create_backup(source, destination)
            self.assertFalse(source.exists())
            self.assertFalse(destination.exists())

            source.write_bytes(b"invalid SQLite data")
            with self.assertRaises(sqlite3.DatabaseError):
                create_backup(source, destination)
            self.assertEqual(list(root.iterdir()), [source])

            source.unlink()
            with closing(sqlite3.connect(source)) as connection:
                connection.execute("CREATE TABLE orders (id INTEGER PRIMARY KEY)")
            with self.assertRaises(ValueError):
                create_backup(source, root / "new-folder" / destination.name)
            self.assertEqual(list(root.iterdir()), [source])

            source.unlink()
            initialize_database(source)
            with mock.patch("backup_orders.validate_snapshot", side_effect=ValueError("检查失败")):
                with self.assertRaises(ValueError):
                    create_backup(source, destination)
            self.assertEqual(list(root.iterdir()), [source])

            destination.write_bytes(b"previous backup")
            with self.assertRaises(FileExistsError):
                create_backup(source, destination)
            with self.assertRaises(FileExistsError):
                create_backup(source, source)
            self.assertEqual(destination.read_bytes(), b"previous backup")
            self.assertEqual(set(root.iterdir()), {source, destination})

    def test_exclusive_lock_times_out_without_publishing_snapshot(self):
        with tempfile.TemporaryDirectory(prefix="takeout-backup-") as directory:
            root = Path(directory)
            source = root / "live.sqlite3"
            initialize_database(source)
            with closing(sqlite3.connect(source)) as writer:
                def lock_after_preflight(connection):
                    require_orders_schema(connection)
                    writer.execute("BEGIN EXCLUSIVE")

                with mock.patch("backup_orders.require_orders_schema", side_effect=lock_after_preflight):
                    with self.assertRaisesRegex(TimeoutError, "备份复制超时"):
                        create_backup(source, root / "backup.sqlite3", timeout=0.05)
            self.assertEqual(list(root.iterdir()), [source])


if __name__ == "__main__":
    unittest.main()
