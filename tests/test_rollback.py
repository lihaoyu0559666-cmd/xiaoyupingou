import json
import secrets
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from fastapi import HTTPException, Request, Response

from backup_orders import create_backup
from server import OrderInput, StatusInput, create_app, initialize_database
from test_recovery import endpoint


def seed_legacy_order(path, order, token):
    # Freeze the old schema so future migrations do not change the rehearsal baseline.
    with closing(sqlite3.connect(path)) as db, db:
        db.execute("""
            CREATE TABLE orders (
                id INTEGER PRIMARY KEY,
                request_id TEXT NOT NULL UNIQUE,
                request_payload TEXT NOT NULL,
                lookup_token TEXT NOT NULL UNIQUE,
                items_json TEXT NOT NULL,
                note TEXT NOT NULL,
                total_cents INTEGER NOT NULL,
                status TEXT NOT NULL,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        """)
        payload = json.dumps([[("chicken-rice", 1)], order.note], ensure_ascii=False)
        timestamp = "2025-02-01T12:00:00+00:00"
        db.execute("""
            INSERT INTO orders (
                id, request_id, request_payload, lookup_token, items_json, note,
                total_cents, status, created_at, updated_at
            ) VALUES (17, ?, ?, ?, '[]', ?, 2380, 'accepted', ?, ?)
        """, (order.request_id, payload, token, order.note, timestamp, timestamp))


def order_request(token):
    return Request({"type": "http", "headers": [(b"authorization", f"Bearer {token}".encode("ascii"))]})


class RollbackTest(unittest.TestCase):
    def test_stage_pre_upgrade_snapshot_without_losing_orders_in_upgraded_database(self):
        with tempfile.TemporaryDirectory(prefix="takeout-rollback-") as directory:
            root = Path(directory)
            live = root / "orders.sqlite3"
            snapshot = root / "before-upgrade.sqlite3"
            staged = root / "staged-rollback.sqlite3"
            legacy_token = secrets.token_urlsafe(32)
            legacy_number = "WM-000017"
            legacy = OrderInput.model_validate({
                "request_id": secrets.token_hex(32),
                "items": [{"menu_id": "chicken-rice", "quantity": 1}],
                "note": "升级前样例订单",
            })
            seed_legacy_order(live, legacy, legacy_token)
            create_backup(live, snapshot)
            original_snapshot = snapshot.read_bytes()

            initialize_database(live)
            current = create_app(live, "test-staff", "test-password")
            submit = endpoint(current, "POST", "/api/orders")
            later = submit(OrderInput.model_validate({
                "request_id": secrets.token_hex(32),
                "items": [{"menu_id": "cucumber", "quantity": 1}],
                "contact": {"name": "样例顾客", "phone": "13800001234", "address": "示例路1号"},
            }), Response(status_code=201))
            update = endpoint(current, "POST", "/api/staff/orders/{order_id}/status")
            update(17, StatusInput(status="completed"))
            upgraded_bytes = live.read_bytes()

            create_backup(snapshot, staged)
            initialize_database(staged)
            restored = create_app(staged, "test-staff", "test-password")
            view = endpoint(restored, "GET", "/api/orders/{order_number}")
            order = view(legacy_number, order_request(legacy_token))
            self.assertEqual((order["status"], order["total_cents"]), ("accepted", 2380))

            submit = endpoint(restored, "POST", "/api/orders")
            response = Response(status_code=201)
            replay = submit(legacy, response)
            self.assertEqual(response.status_code, 200)
            self.assertEqual(replay, {**order, "lookup_token": legacy_token})

            with self.assertRaises(HTTPException) as error:
                view(later["order_number"], order_request(later["lookup_token"]))
            self.assertEqual(error.exception.status_code, 404)
            staff_orders = endpoint(restored, "GET", "/api/staff/orders")()
            self.assertEqual([row["order_number"] for row in staff_orders], [legacy_number])
            self.assertIsNone(staff_orders[0]["contact"])

            self.assertEqual(snapshot.read_bytes(), original_snapshot)
            self.assertEqual(live.read_bytes(), upgraded_bytes)
            view = endpoint(current, "GET", "/api/orders/{order_number}")
            self.assertEqual(view(legacy_number, order_request(legacy_token))["status"], "completed")
            self.assertEqual(view(later["order_number"], order_request(later["lookup_token"]))["status"], "pending")

    def test_corrupt_snapshot_leaves_active_database_and_destination_intact(self):
        with tempfile.TemporaryDirectory(prefix="takeout-rollback-") as directory:
            root = Path(directory)
            live = root / "orders.sqlite3"
            invalid = root / "corrupt.sqlite3"
            staged = root / "staged-rollback.sqlite3"
            initialize_database(live)
            live_before = live.read_bytes()
            invalid.write_bytes(b"damaged snapshot")
            with self.assertRaises(sqlite3.DatabaseError):
                create_backup(invalid, staged)
            self.assertFalse(staged.exists())
            self.assertEqual(live.read_bytes(), live_before)


if __name__ == "__main__":
    unittest.main()
