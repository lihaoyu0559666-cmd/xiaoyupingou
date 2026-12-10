import asyncio
import json
import sqlite3
import tempfile
import unittest
from contextlib import closing
from pathlib import Path

from server import create_app, initialize_database


class HealthTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory(prefix="takeout-health-")
        self.addCleanup(directory.cleanup)
        self.db_path = Path(directory.name) / "orders #测试.sqlite3"
        self.app = create_app(self.db_path, "test-user", "test-password")

    async def request(self, path, query_string=b"", headers=()):
        # Exercise the HTTP stack without binding sockets or running startup migrations.
        messages = []
        request_received = False

        async def receive():
            nonlocal request_received
            if request_received:
                await asyncio.Future()
            request_received = True
            return {"type": "http.request", "body": b"", "more_body": False}

        async def send(message):
            messages.append(message)

        scope = {
            "type": "http", "asgi": {"version": "3.0", "spec_version": "2.4"},
            "http_version": "1.1", "scheme": "http", "method": "GET", "path": path,
            "query_string": query_string, "headers": list(headers), "client": ("127.0.0.1", 1234),
            "server": ("127.0.0.1", 8000),
        }
        await asyncio.wait_for(self.app(scope, receive, send), timeout=5)
        return messages

    async def assert_health(self, path, status, body):
        messages = await self.request(path)
        start = messages[0]
        self.assertEqual(start["status"], status)
        self.assertEqual(dict(start["headers"])[b"cache-control"], b"no-store")
        response = b"".join(message["body"] for message in messages[1:] if message["type"] == "http.response.body")
        self.assertEqual(json.loads(response), body)

    async def test_liveness_does_not_depend_on_database(self):
        await self.assert_health("/health/live", 200, {"status": "ok"})
        self.assertFalse(self.db_path.exists())

    async def test_readiness_can_read_an_empty_orders_table(self):
        initialize_database(self.db_path)
        await self.assert_health("/health/ready", 200, {"status": "ok"})

    async def test_readiness_never_creates_a_missing_database(self):
        await self.assert_health("/health/ready", 503, {"status": "unavailable"})
        self.assertFalse(self.db_path.exists())

    async def test_readiness_rejects_missing_orders_table(self):
        with closing(sqlite3.connect(self.db_path)) as db:
            db.execute("CREATE TABLE unrelated (id INTEGER)")
        await self.assert_health("/health/ready", 503, {"status": "unavailable"})

    async def test_readiness_rejects_an_unreadable_database(self):
        self.db_path.write_bytes(b"invalid database")
        await self.assert_health("/health/ready", 503, {"status": "unavailable"})

    async def test_request_log_uses_route_templates_and_server_request_ids(self):
        with self.assertLogs("uvicorn.error", "INFO") as captured:
            messages = await self.request(
                "/api/orders/private-order-reference",
                b"query=sample-customer-address",
                [(b"authorization", b"Bearer fake-secret"), (b"x-request-id", b"caller-setting")],
            )
            other = await self.request("/health/live")
        self.assertEqual(messages[0]["status"], 404)
        first_id = dict(messages[0]["headers"])[b"x-request-id"].decode("ascii")
        second_id = dict(other[0]["headers"])[b"x-request-id"].decode("ascii")
        self.assertRegex(first_id, r"^[0-9a-f]{24}$")
        self.assertNotEqual(first_id, second_id)
        self.assertIn(f"request_id={first_id} method=GET route=/api/orders/{{order_number}} status=404", captured.output[0])
        self.assertRegex(captured.output[0], r" duration_ms=\d+\.\d$")
        combined = "\n".join(captured.output)
        for private_value in ("private-order-reference", "sample-customer-address", "fake-secret", "caller-setting"):
            self.assertNotIn(private_value, combined)
