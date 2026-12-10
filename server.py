import argparse
import hashlib
import json
import logging
import re
import secrets
import sqlite3
import time
import unicodedata
from contextlib import asynccontextmanager, closing, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Annotated

import uvicorn
from fastapi import Depends, FastAPI, HTTPException, Request, Response
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.security import HTTPBasic, HTTPBasicCredentials
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, StringConstraints, field_validator


ROOT = Path(__file__).resolve().parent
WEB = ROOT / "web"
DATABASE = ROOT / "data" / "orders.sqlite3"
CONFIG = ROOT / "config.local.json"

MENU = {
    "chicken-rice": {
        "name": "照烧鸡腿饭", "description": "照烧鸡腿、炒青菜和米饭", "price_cents": 2380,
    },
    "tomato-noodles": {
        "name": "番茄鸡蛋面", "description": "番茄汤底、鸡蛋和面条", "price_cents": 1880,
    },
    "cucumber": {
        "name": "蒜香拍黄瓜", "description": "爽脆黄瓜，拌蒜末和香醋", "price_cents": 680,
    },
    "soy-milk": {
        "name": "原味豆浆", "description": "一杯原味豆浆", "price_cents": 500,
    },
}

PREVIOUS_STATUS = {"accepted": "pending", "rejected": "pending", "completed": "accepted"}
REQUEST_LOG = logging.getLogger("uvicorn.error")


class LineInput(BaseModel):
    model_config = ConfigDict(strict=True, extra="ignore")

    menu_id: Annotated[str, Field(min_length=1, max_length=64)]
    quantity: Annotated[int, Field(ge=1, le=20)]


class DeliveryInput(BaseModel):
    model_config = ConfigDict(strict=True, extra="ignore")

    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=40)]
    phone: Annotated[str, Field(min_length=1, max_length=40)]
    address: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]

    @field_validator("phone")
    @classmethod
    def validate_phone(cls, value):
        phone = re.sub(r"[\s().-]", "", unicodedata.normalize("NFKC", value))
        if not re.fullmatch(r"\+?[0-9]{7,15}", phone):
            raise ValueError("请填写有效的联系电话")
        return phone


class OrderInput(BaseModel):
    model_config = ConfigDict(strict=True, extra="ignore")

    request_id: Annotated[str, Field(pattern=r"^[a-f0-9]{64}$")]
    items: Annotated[list[LineInput], Field(min_length=1, max_length=30)]
    note: Annotated[str, Field(max_length=200)] = ""
    # Missing contact is accepted only when replaying an already committed legacy order.
    contact: DeliveryInput | None = None


class StatusInput(BaseModel):
    status: Annotated[str, Field(pattern=r"^(accepted|rejected|completed)$")]


def now_utc():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


@contextmanager
def database(path):
    with closing(sqlite3.connect(path, timeout=5)) as connection, connection:
        connection.row_factory = sqlite3.Row
        yield connection


def initialize_database(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with database(path) as db:
        db.execute("BEGIN IMMEDIATE")
        db.execute("""
            CREATE TABLE IF NOT EXISTS orders (
                id INTEGER PRIMARY KEY,
                request_id TEXT NOT NULL UNIQUE,
                request_payload TEXT NOT NULL,
                lookup_token TEXT NOT NULL UNIQUE,
                items_json TEXT NOT NULL,
                note TEXT NOT NULL,
                contact_json TEXT,
                total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
                status TEXT NOT NULL CHECK (status IN ('pending', 'accepted', 'rejected', 'completed')),
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            )
        """)
        if "contact_json" not in {column["name"] for column in db.execute("PRAGMA table_info(orders)")}:
            db.execute("ALTER TABLE orders ADD COLUMN contact_json TEXT")
        db.execute("CREATE INDEX IF NOT EXISTS orders_by_status ON orders(status, id DESC)")


def order_summary(row):
    return {
        "order_number": f"WM-{row['id']:06d}",
        "status": row["status"],
        "total_cents": row["total_cents"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


def create_app(db_path: Path, staff_username: str, staff_password: str):
    @asynccontextmanager
    async def lifespan(_app):
        initialize_database(db_path)
        yield

    app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)
    app.mount("/assets", StaticFiles(directory=WEB / "assets"), name="assets")
    basic_auth = HTTPBasic(realm="Takeout Staff")

    def require_staff(credentials: Annotated[HTTPBasicCredentials, Depends(basic_auth)]):
        username_ok = secrets.compare_digest(credentials.username.encode(), staff_username.encode())
        password_ok = secrets.compare_digest(credentials.password.encode(), staff_password.encode())
        if not (username_ok and password_ok):
            raise HTTPException(401, "店员凭证错误", {"WWW-Authenticate": 'Basic realm="Takeout Staff"'})

    def require_json(request: Request):
        media_type = request.headers.get("Content-Type", "").split(";", 1)[0].strip().lower()
        if media_type != "application/json":
            raise HTTPException(415, "请求应使用 application/json")

    @app.middleware("http")
    async def response_headers(request, call_next):
        started = time.perf_counter()
        request_id = secrets.token_hex(12)
        status_code = 500
        try:
            response = await call_next(request)
            status_code = response.status_code
        finally:
            route = getattr(request.scope.get("route"), "path", "-")
            method = request.method if request.method in {"GET", "POST", "HEAD", "OPTIONS"} else "-"
            REQUEST_LOG.info(
                "request_id=%s method=%s route=%s status=%s duration_ms=%.1f",
                request_id, method, route, status_code, (time.perf_counter() - started) * 1000,
            )
        response.headers["X-Request-ID"] = request_id
        response.headers["Cache-Control"] = "no-store"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
        )
        return response

    @app.get("/health/live", include_in_schema=False)
    def liveness():
        return {"status": "ok"}

    @app.get("/health/ready", include_in_schema=False)
    def readiness(response: Response):
        try:
            uri = db_path.absolute().as_uri() + "?mode=ro"
            with closing(sqlite3.connect(uri, uri=True, timeout=1)) as db:
                db.execute("SELECT 1 FROM orders LIMIT 1").fetchone()
        except (sqlite3.Error, OSError):
            response.status_code = 503
            return {"status": "unavailable"}
        return {"status": "ok"}

    @app.get("/", include_in_schema=False)
    def home():
        return RedirectResponse("/order")

    @app.get("/order")
    @app.get("/demo", include_in_schema=False)
    def customer_page():
        return FileResponse(WEB / "order.html")

    @app.get("/wechat/miniprogram/services/delivery.js", include_in_schema=False)
    def delivery_parser():
        return FileResponse(ROOT / "wechat" / "miniprogram" / "services" / "delivery.js", media_type="text/javascript")

    @app.get("/staff", dependencies=[Depends(require_staff)])
    def staff_page():
        return FileResponse(WEB / "staff.html")

    @app.get("/api/menu")
    def read_menu():
        return [{"id": menu_id, **item} for menu_id, item in MENU.items()]

    @app.post("/api/orders", status_code=201, dependencies=[Depends(require_json)])
    def create_order(order: OrderInput, response: Response):
        quantities = {line.menu_id: line.quantity for line in order.items}
        if len(quantities) != len(order.items):
            raise HTTPException(422, "同一道菜请合并数量")
        contact = order.contact.model_dump() if order.contact is not None else None
        payload_parts = [sorted(quantities.items()), order.note]
        if contact is not None:
            payload_parts.append(contact)
        payload = json.dumps(payload_parts, ensure_ascii=False)
        if contact is not None:
            payload = "delivery:" + hashlib.sha256(payload.encode("utf-8")).hexdigest()

        # Reserve the writer before looking for a replay so simultaneous requests are serialized.
        with database(db_path) as db:
            db.execute("BEGIN IMMEDIATE")
            row = db.execute("SELECT * FROM orders WHERE request_id = ?", (order.request_id,)).fetchone()
            if row is not None:
                if row["request_payload"] != payload:
                    raise HTTPException(409, "此请求标识已用于内容不同的订单")
                response.status_code = 200
            else:
                if contact is None:
                    raise HTTPException(422, "请填写收货人姓名、联系电话和详细地址")
                if not quantities.keys() <= MENU.keys():
                    raise HTTPException(422, "菜单有更新，请重新选择菜品")
                items = [{"menu_id": key, "quantity": count, **MENU[key]} for key, count in quantities.items()]
                total_cents = sum(line["quantity"] * line["price_cents"] for line in items)
                timestamp = now_utc()
                cursor = db.execute("""
                    INSERT INTO orders (
                        request_id, request_payload, lookup_token, items_json, note, contact_json,
                        total_cents, status, created_at, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
                """, (order.request_id, payload, secrets.token_urlsafe(32), json.dumps(items, ensure_ascii=False),
                      order.note, json.dumps(contact, ensure_ascii=False), total_cents, timestamp, timestamp))
                row = db.execute("SELECT * FROM orders WHERE id = ?", (cursor.lastrowid,)).fetchone()

        return {**order_summary(row), "lookup_token": row["lookup_token"]}

    @app.get("/api/orders/{order_number}")
    def read_order(order_number: str, request: Request):
        scheme, _, token = request.headers.get("Authorization", "").partition(" ")
        if scheme.lower() != "bearer" or len(token) != 43:
            raise HTTPException(404, "订单不存在或查询凭证无效")
        with database(db_path) as db:
            row = db.execute("SELECT * FROM orders WHERE lookup_token = ?", (token,)).fetchone()
        if row is None or order_summary(row)["order_number"] != order_number:
            raise HTTPException(404, "订单不存在或查询凭证无效")
        return order_summary(row)

    @app.get("/api/staff/orders", dependencies=[Depends(require_staff)])
    def staff_orders():
        with database(db_path) as db:
            db.execute("BEGIN")
            active = db.execute("""
                SELECT * FROM orders WHERE status IN ('pending', 'accepted') ORDER BY id DESC
            """).fetchall()
            closed = db.execute("""
                SELECT * FROM orders WHERE status IN ('rejected', 'completed')
                ORDER BY updated_at DESC, id DESC LIMIT 50
            """).fetchall()
        return [
            {
                **order_summary(row), "id": row["id"], "items": json.loads(row["items_json"]), "note": row["note"],
                "contact": json.loads(row["contact_json"]) if row["contact_json"] is not None else None,
            }
            for row in [*active, *closed]
        ]

    @app.post("/api/staff/orders/{order_id}/status", dependencies=[Depends(require_staff), Depends(require_json)])
    def change_status(order_id: int, change: StatusInput):
        status = change.status
        # Check the predecessor in the UPDATE itself, including during simultaneous staff actions.
        with database(db_path) as db:
            db.execute("BEGIN IMMEDIATE")
            cursor = db.execute("""
                UPDATE orders SET status = ?, updated_at = ? WHERE id = ? AND status = ?
            """, (status, now_utc(), order_id, PREVIOUS_STATUS[status]))
            row = db.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
            if row is None:
                raise HTTPException(404, "订单不存在")
            if cursor.rowcount != 1:
                raise HTTPException(409, "订单状态已变化，请刷新后查看")
        return order_summary(row)

    return app


def read_config(path):
    if not path.exists():
        try:
            with path.open("x", encoding="utf-8") as file:
                json.dump({"port": 8000, "staff_username": "staff", "staff_password": secrets.token_urlsafe(18)},
                          file, indent=2)
                file.write("\n")
        except FileExistsError:
            pass

    config = json.loads(path.read_text(encoding="utf-8-sig"))
    port, username, password = (config[key] for key in ("port", "staff_username", "staff_password"))
    if type(port) is not int or not 1 <= port <= 65535:
        raise ValueError("port 必须是 1 到 65535 之间的整数")
    for value in (username, password):
        if not isinstance(value, str) or not value or not all(33 <= ord(char) <= 126 for char in value):
            raise ValueError("店员账号和密码应使用可打印的 ASCII 字符，且不含空格")
    if ":" in username:
        raise ValueError("店员账号不能含冒号")
    return port, username, password


def main():
    parser = argparse.ArgumentParser(description="小宇拼购 · Windows 本地外卖接单")
    parser.add_argument("--lan", action="store_true", help="在本次运行中监听局域网")
    args = parser.parse_args()
    try:
        port, username, password = read_config(CONFIG)
    except (OSError, ValueError, KeyError, TypeError) as error:
        parser.exit(2, f"无法读取 {CONFIG.name}：{error}\n")

    host = "0.0.0.0" if args.lan else "127.0.0.1"
    print(f"顾客页 http://127.0.0.1:{port}/order  |  店员页 http://127.0.0.1:{port}/staff", flush=True)
    print(f"店员凭证请查看 {CONFIG.name}", flush=True)
    uvicorn.run(create_app(DATABASE, username, password), host=host, port=port, proxy_headers=False, access_log=False)


if __name__ == "__main__":
    main()
