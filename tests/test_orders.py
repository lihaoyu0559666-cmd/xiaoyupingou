import base64
import concurrent.futures
import json
import secrets
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import closing
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


ROOT = Path(__file__).resolve().parents[1]
CONTACT = {"name": "测试小满", "phone": "13800001234", "address": "示例路18号2幢502室"}
TEST_SERVER = """
import sys
from pathlib import Path
import uvicorn
from server import create_app
app = create_app(Path(sys.argv[1]), 'test-staff', sys.argv[3])
uvicorn.run(app, host='127.0.0.1', port=int(sys.argv[2]), log_level='warning')
"""


class OrdersTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="takeout-api-")
        self.addCleanup(directory.cleanup)
        self.db_path = Path(directory.name) / "orders.sqlite3"
        with closing(socket.socket()) as sock:
            sock.bind(("127.0.0.1", 0))
            self.port = sock.getsockname()[1]
        self.base = f"http://127.0.0.1:{self.port}"
        self.password = secrets.token_urlsafe(18)
        self.auth = "Basic " + base64.b64encode(f"test-staff:{self.password}".encode()).decode()
        self.start_server()

    def start_server(self):
        self.process = subprocess.Popen(
            [sys.executable, "-c", TEST_SERVER, str(self.db_path), str(self.port), self.password], cwd=ROOT,
        )
        self.addCleanup(self.stop_server, self.process)
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline and self.process.poll() is None:
            try:
                if self.request("/api/menu")[0] == 200:
                    return
            except (URLError, TimeoutError):
                time.sleep(0.05)
        self.fail("Temporary server did not start")

    @staticmethod
    def stop_server(process):
        if process.poll() is None:
            process.terminate()
        process.wait(timeout=10)

    def request(self, path, body=None, auth=None):
        headers = {"Authorization": auth} if auth else {}
        data = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body).encode()
        request = Request(self.base + path, data=data, headers=headers)
        try:
            response = urlopen(request, timeout=5)
        except HTTPError as error:
            response = error
        with response:
            raw = response.read()
            content = json.loads(raw) if response.headers.get_content_type() == "application/json" else raw
            return response.status, content

    def test_deduplication_permissions_pricing_and_restart(self):
        status, menu = self.request("/api/menu")
        self.assertEqual(status, 200)
        self.assertEqual(self.request("/order")[0], 200)
        self.assertEqual(self.request("/demo")[0], 200)
        self.assertEqual(self.request("/wechat/miniprogram/services/delivery.js")[0], 200)
        self.assertEqual(self.request("/staff")[0], 401)
        self.assertEqual(self.request("/staff", auth=self.auth)[0], 200)
        self.assertEqual(self.request("/api/staff/orders")[0], 401)
        self.assertEqual(self.request("/api/staff/orders/1/status", {"status": "accepted"})[0], 401)
        self.assertEqual(self.request("/api/orders")[0], 405)

        body = {
            "request_id": secrets.token_hex(32),
            "items": [{"menu_id": menu[0]["id"], "quantity": 2, "price_cents": 1}],
            "total_cents": 2,
            "note": "测试少辣",
            "contact": CONTACT,
        }
        self.assertEqual(self.request("/api/orders", {**body, "items": []})[0], 422)
        self.assertEqual(self.request("/api/orders", {**body, "contact": None})[0], 422)
        for field, invalid in [("name", " "), ("phone", "abc"), ("address", " ")]:
            self.assertEqual(self.request("/api/orders", {**body, "contact": {**CONTACT, field: invalid}})[0], 422)
        with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:
            replies = list(pool.map(lambda _: self.request("/api/orders", body), range(8)))
        self.assertCountEqual([status for status, _ in replies], [201] + [200] * 7)
        first = replies[0][1]
        self.assertTrue(all(order == first for _, order in replies))
        self.assertEqual(first["total_cents"], menu[0]["price_cents"] * 2)
        self.assertEqual(first["status"], "pending")
        self.assertNotIn("contact", first)
        with closing(sqlite3.connect(self.db_path)) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM orders").fetchone(), (1,))
            self.assertEqual(db.execute("PRAGMA integrity_check").fetchone(), ("ok",))
        self.assertEqual(self.request("/api/orders", {**body, "note": "内容不同"})[0], 409)
        self.assertEqual(self.request("/api/orders", {**body, "contact": {**CONTACT, "address": "另一处"}})[0], 409)
        path = f"/api/orders/{first['order_number']}"
        auth = f"Bearer {first['lookup_token']}"
        self.assertEqual(self.request(path)[0], 404)
        self.assertEqual(self.request(path, auth=f"Bearer {secrets.token_urlsafe(32)}")[0], 404)
        self.assertEqual(self.request(path, auth=auth)[1]["status"], "pending")
        self.assertNotIn("contact", self.request(path, auth=auth)[1])
        orders = self.request("/api/staff/orders", auth=self.auth)[1]
        self.assertEqual(len(orders), 1)
        self.assertEqual(orders[0]["note"], body["note"])
        self.assertEqual(orders[0]["contact"], CONTACT)
        self.assertNotIn("lookup_token", orders[0])

        transition = f"/api/staff/orders/{orders[0]['id']}/status"
        self.assertEqual(self.request(transition, {"status": "completed"}, self.auth)[0], 409)
        self.assertEqual(self.request(transition, {"status": "accepted"}, self.auth)[0], 200)
        self.assertEqual(self.request(path, auth=auth)[1]["status"], "accepted")
        self.assertEqual(self.request(transition, {"status": "rejected"}, self.auth)[0], 409)
        self.assertEqual(self.request(transition, {"status": "completed"}, self.auth)[0], 200)

        self.stop_server(self.process)
        self.start_server()
        self.assertEqual(self.request(path, auth=auth)[1]["status"], "completed")
        replay_status, replay = self.request("/api/orders", body)
        self.assertEqual((replay_status, replay["order_number"], replay["lookup_token"], replay["status"]),
                         (200, first["order_number"], first["lookup_token"], "completed"))
        self.assertEqual(len(self.request("/api/staff/orders", auth=self.auth)[1]), 1)
        self.assertEqual(self.request("/api/staff/orders", auth=self.auth)[1][0]["contact"], CONTACT)

        second_status, second = self.request("/api/orders", {**body, "request_id": secrets.token_hex(32)})
        self.assertEqual(second_status, 201)
        second_order = next(order for order in self.request("/api/staff/orders", auth=self.auth)[1]
                            if order["order_number"] == second["order_number"])
        second_path = f"/api/orders/{second['order_number']}"
        self.assertEqual(self.request(second_path, auth=auth)[0], 404)
        self.assertEqual(self.request(f"/api/staff/orders/{second_order['id']}/status",
                                      {"status": "rejected"}, self.auth)[0], 200)
        self.assertEqual(self.request(second_path, auth=f"Bearer {second['lookup_token']}")[1]["status"], "rejected")

    def test_legacy_schema_and_order_replay(self):
        self.stop_server(self.process)
        body = {"request_id": secrets.token_hex(32), "items": [{"menu_id": "chicken-rice", "quantity": 1}], "note": "旧单"}
        lookup_token = secrets.token_urlsafe(32)
        with closing(sqlite3.connect(self.db_path)) as db, db:
            db.execute("ALTER TABLE orders DROP COLUMN contact_json")
            db.execute("""
                INSERT INTO orders (request_id, request_payload, lookup_token, items_json, note,
                                    total_cents, status, created_at, updated_at)
                VALUES (?, ?, ?, '[]', '旧单', 2380, 'accepted', '2026-12-09T08:00:00Z', '2026-12-09T08:00:00Z')
            """, (body["request_id"], json.dumps([[['chicken-rice', 1]], body["note"]], ensure_ascii=False), lookup_token))
        self.start_server()
        status, replay = self.request("/api/orders", body)
        self.assertEqual((status, replay["status"], replay["lookup_token"]), (200, "accepted", lookup_token))
        self.assertIsNone(self.request("/api/staff/orders", auth=self.auth)[1][0]["contact"])
        self.assertEqual(self.request("/api/orders", {**body, "contact": CONTACT})[0], 409)

    @unittest.skipUnless(shutil.which("node"), "Node.js is needed for the Mini Program logic check")
    def test_mini_program_client_with_temporary_api(self):
        result = subprocess.run(
            ["node", str(ROOT / "tests" / "mini_program.cjs"), self.base, self.auth],
            cwd=ROOT, text=True, capture_output=True, timeout=25,
        )
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)


if __name__ == "__main__":
    unittest.main()
