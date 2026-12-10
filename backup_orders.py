import argparse
import os
import sqlite3
import tempfile
import time
from contextlib import closing
from pathlib import Path


# The startup migration adds contact_json to backups made with the original schema.
REQUIRED_ORDER_COLUMNS = {
    "id", "request_id", "request_payload", "lookup_token", "items_json",
    "note", "total_cents", "status", "created_at", "updated_at",
}


def require_orders_schema(connection):
    table = connection.execute("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'orders'").fetchone()
    columns = {row[1] for row in connection.execute("PRAGMA table_info(orders)")}
    if table is None or not REQUIRED_ORDER_COLUMNS <= columns:
        raise ValueError("数据库缺少订单表或必需的订单字段。")


def validate_snapshot(connection):
    require_orders_schema(connection)
    if connection.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise ValueError("SQLite 完整性检查未通过。")


def create_backup(source: Path, destination: Path, *, timeout=60):
    source = source.resolve(strict=True)
    if not source.is_file():
        raise ValueError("源路径必须指向订单数据库文件。")
    if os.path.lexists(destination):
        raise FileExistsError("目标已存在，请指定新的备份文件名。")

    with closing(sqlite3.connect(f"{source.as_uri()}?mode=ro", uri=True, timeout=min(timeout, 5))) as live:
        require_orders_schema(live)
        destination.parent.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix=".orders-backup-", dir=destination.parent) as temp:
            snapshot = Path(temp) / "orders.sqlite3"
            with closing(sqlite3.connect(snapshot)) as copy:
                deadline = time.monotonic() + timeout

                def check_deadline(status, _remaining, _total):
                    if status != sqlite3.SQLITE_DONE and time.monotonic() >= deadline:
                        raise TimeoutError("备份复制超时，请确认数据库可读取后重试。")

                live.backup(copy, pages=256, progress=check_deadline, sleep=0.05)
                # A single backup file must be readable without a WAL sidecar.
                if copy.execute("PRAGMA journal_mode = DELETE").fetchone() != ("delete",):
                    raise ValueError("无法生成独立的 SQLite 备份文件。")
                validate_snapshot(copy)
            # Both operations publish atomically and fail if the destination appeared meanwhile.
            if os.name == "nt":
                snapshot.rename(destination)
            else:
                os.link(snapshot, destination)


def main():
    parser = argparse.ArgumentParser(description="创建经过完整性检查的 SQLite 订单快照，服务可保持运行。")
    parser.add_argument("source", type=Path, help="现有订单数据库")
    parser.add_argument("destination", type=Path, help="新备份文件路径")
    args = parser.parse_args()
    try:
        create_backup(args.source, args.destination)
    except (OSError, ValueError, sqlite3.Error) as error:
        parser.exit(1, f"备份失败：{error}\n")
    print(f"备份已创建并通过完整性检查：{args.destination}")


if __name__ == "__main__":
    main()
