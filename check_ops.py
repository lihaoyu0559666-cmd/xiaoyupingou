"""Read-only checks for a local order service and its backup directory."""

import argparse
import ipaddress
import json
import math
import shutil
import sqlite3
import time
from contextlib import closing, contextmanager
from dataclasses import asdict, dataclass
from http.client import HTTPException
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, build_opener

from backup_orders import validate_snapshot


@dataclass(frozen=True)
class Check:
    name: str
    ok: bool
    message: str


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def local_endpoint(value):
    try:
        url = urlsplit(value)
        host = ipaddress.ip_address(url.hostname or "")
        if (url.scheme == "http" and host.is_loopback and url.username is None
                and not getattr(host, "scope_id", None) and url.path in ("", "/")
                and not url.query and not url.fragment and url.port != 0):
            address = f"[{host}]" if host.version == 6 else str(host)
            port = f":{url.port}" if url.port is not None else ""
            return f"http://{address}{port}/health/ready"
    except ValueError:
        pass
    raise argparse.ArgumentTypeError("请使用环回 HTTP 地址，例如 http://127.0.0.1:8000。")


def nonnegative(value):
    try:
        number = float(value)
    except ValueError:
        number = math.nan
    if not math.isfinite(number) or number < 0:
        raise argparse.ArgumentTypeError("请输入有限的非负数。")
    return number


def check_readiness(endpoint, timeout):
    name = "服务"
    opener = build_opener(ProxyHandler({}), NoRedirect())
    try:
        with opener.open(endpoint, timeout=timeout) as response:
            body = response.read(4097)
            if response.status == 200 and len(body) <= 4096 and json.loads(body) == {"status": "ok"}:
                return Check(name, True, "服务就绪。")
    except HTTPError as error:
        error.close()
        return Check(name, False, f"服务未就绪，HTTP {error.code}。")
    except (URLError, HTTPException, OSError, ValueError):
        pass
    return Check(name, False, "未收到有效的就绪响应。")


@contextmanager
def readonly_db(path, timeout, *, snapshot=False):
    uri = path.resolve().as_uri() + "?mode=ro"
    if snapshot:
        uri += "&immutable=1"
    with closing(sqlite3.connect(uri, uri=True, timeout=timeout)) as connection:
        deadline = time.monotonic() + timeout
        connection.set_progress_handler(lambda: time.monotonic() >= deadline, 1000)
        yield connection


def check_queue(database, max_minutes, timeout, *, now=None):
    name = "待接单"
    try:
        with readonly_db(database, timeout) as connection:
            count, dated, oldest = connection.execute("""
                SELECT COUNT(*), COUNT(strftime('%s', created_at)),
                       MIN(CAST(strftime('%s', created_at) AS INTEGER))
                FROM orders WHERE status = 'pending'
            """).fetchone()
    except (OSError, sqlite3.Error):
        return Check(name, False, "无法读取待接单统计。")
    if count == 0:
        return Check(name, True, "没有待接订单。")
    now = time.time() if now is None else now
    if dated != count or oldest > now:
        return Check(name, False, "待接单时间记录无效。")
    minutes = (now - oldest) / 60
    return Check(name, minutes <= max_minutes,
                 f"共 {count} 单，最早一单已等待 {minutes:.1f} 分钟，阈值 {max_minutes:g} 分钟。")


def check_disk(database, min_mib):
    name = "磁盘"
    try:
        available = shutil.disk_usage(database.resolve().parent).free / (1024 ** 2)
    except OSError:
        return Check(name, False, "无法读取订单库所在磁盘。")
    return Check(name, available >= min_mib, f"可用 {available:.0f} MiB，阈值 {min_mib:g} MiB。")


def check_backup(directory, database, max_minutes, timeout, *, now=None):
    name = "备份"
    newest = None
    deadline = time.monotonic() + timeout
    try:
        for candidate in directory.glob("*.sqlite3"):
            if time.monotonic() >= deadline:
                return Check(name, False, "扫描备份目录超时。")
            if candidate.is_symlink() or not candidate.is_file():
                continue
            try:
                if candidate.samefile(database):
                    continue
            except FileNotFoundError:
                pass
            mtime = candidate.stat().st_mtime
            if newest is None or mtime > newest[0]:
                newest = mtime, candidate
        if newest is None:
            return Check(name, False, "未找到独立的 SQLite 备份。")
        mtime, candidate = newest
        if candidate.with_name(candidate.name + "-wal").exists():
            return Check(name, False, "最新备份包含 WAL 附属文件，需要独立快照。")
        with readonly_db(candidate, timeout, snapshot=True) as connection:
            validate_snapshot(connection)
    except (OSError, sqlite3.Error, ValueError):
        return Check(name, False, "无法读取或校验最新备份。")
    now = time.time() if now is None else now
    minutes = (now - mtime) / 60
    if minutes < 0:
        return Check(name, False, "最新备份的修改时间晚于当前时间。")
    return Check(name, minutes <= max_minutes,
                 f"最新备份已校验，文件距今 {minutes:.1f} 分钟，阈值 {max_minutes:g} 分钟。")


def main(argv=None):
    parser = argparse.ArgumentParser(description="检查本地订单服务、待接单、磁盘及备份。")
    parser.add_argument("--base-url", type=local_endpoint, required=True, help="本地服务的环回 HTTP 地址")
    parser.add_argument("--db", type=Path, required=True, help="订单数据库文件")
    parser.add_argument("--backups", type=Path, required=True, help="存放 .sqlite3 快照的目录")
    parser.add_argument("--max-pending-minutes", type=nonnegative, default=15, help="待接单最长等待时间")
    parser.add_argument("--min-free-mib", type=nonnegative, default=1024, help="订单库所在盘最少可用 MiB")
    parser.add_argument("--max-backup-age-minutes", type=nonnegative, default=60, help="备份文件最长有效时长")
    parser.add_argument("--timeout-seconds", type=nonnegative, default=5, help="网络与 SQLite 检查超时秒数")
    parser.add_argument("--json", action="store_true", help="输出 JSON 检查结果")
    args = parser.parse_args(argv)
    if not args.timeout_seconds:
        parser.error("--timeout-seconds 必须大于 0。")

    checks = [
        check_readiness(args.base_url, args.timeout_seconds),
        check_queue(args.db, args.max_pending_minutes, args.timeout_seconds),
        check_disk(args.db, args.min_free_mib),
        check_backup(args.backups, args.db, args.max_backup_age_minutes, args.timeout_seconds),
    ]
    healthy = all(check.ok for check in checks)
    if args.json:
        print(json.dumps({"ok": healthy, "checks": [asdict(check) for check in checks]}, ensure_ascii=False))
    else:
        for check in checks:
            verdict = "通过" if check.ok else "异常"
            print(f"[{verdict}] {check.name}：{check.message}")
    return 0 if healthy else 1


if __name__ == "__main__":
    raise SystemExit(main())
