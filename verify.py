"""Run project checks with isolated test data and local-only services."""

import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parent


def run(*args, cwd=ROOT, env=None):
    subprocess.run(args, cwd=cwd, env=env, check=True)


def check_sources(node):
    python_sources = [*ROOT.glob("*.py"), *(ROOT / "tests").glob("test_*.py")]
    for path in python_sources:
        compile(path.read_bytes(), str(path.relative_to(ROOT)), "exec")

    project = json.loads((ROOT / "wechat/project.config.json").read_text(encoding="utf-8"))
    app_root = (ROOT / "wechat" / project["miniprogramRoot"]).resolve()
    if not app_root.is_relative_to(ROOT / "wechat"):
        raise ValueError("小程序代码目录须在项目的 wechat 目录内。")
    app = json.loads((app_root / "app.json").read_text(encoding="utf-8"))
    for page in app["pages"]:
        page_path = (app_root / page).resolve()
        if not page_path.is_relative_to(app_root) or any(
            not page_path.with_suffix(ext).is_file() for ext in (".js", ".wxml")
        ):
            raise ValueError(f"小程序页面文件缺失或路径不正确：{page}")

    for path in app_root.rglob("*.json"):
        json.loads(path.read_text(encoding="utf-8"))
    javascript_sources = [
        *(ROOT / "web/assets").glob("*.js"), *app_root.rglob("*.js"),
        *(ROOT / "tests").glob("*.cjs"), *(ROOT / "tests").glob("*.mjs"),
    ]
    for path in sorted(javascript_sources):
        run(node, "--check", str(path))
    return app_root, app["pages"]


def check_wechat_compiler(compiler_dir, app_root, pages):
    tools = compiler_dir.resolve()
    wcc, wcsc = (tools / name for name in ("wcc.exe", "wcsc.exe"))
    if not (wcc.is_file() and wcsc.is_file()):
        raise ValueError(f"微信编译器目录缺少 wcc.exe 或 wcsc.exe：{tools}")

    with tempfile.TemporaryDirectory(prefix="checkout-wechat-") as directory:
        output = Path(directory)
        for index, page in enumerate(pages):
            template_output = output / f"page-{index}-wxml.js"
            run(str(wcc), "-o", str(template_output), page + ".wxml", cwd=app_root)
            if template_output.stat().st_size == 0:
                raise ValueError(f"微信模板编译未生成内容：{page}")
            page_style = page + ".wxss"
            styles = [name for name in (page_style, "app.wxss") if (app_root / name).is_file()]
            if styles:
                style_output = output / f"page-{index}-wxss.js"
                run(str(wcsc), "-lc", "-pc", str(int(page_style in styles)),
                    "-o", str(style_output), *styles, cwd=app_root)
                if style_output.stat().st_size == 0:
                    raise ValueError(f"微信样式编译未生成内容：{page}")


def check_api_and_recovery():
    suite = unittest.defaultTestLoader.discover(str(ROOT / "tests"))
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    if not result.wasSuccessful() or result.skipped or not result.testsRun:
        raise ValueError("必测用例存在失败、跳过或未发现。")


def main():
    parser = argparse.ArgumentParser(description="运行小宇拼购的本机自动验收。")
    parser.add_argument("--core", action="store_true", help="跳过浏览器回归")
    parser.add_argument("--wechat-tools", type=Path, help="可选的微信开发者工具 wcc-exec 目录")
    args = parser.parse_args()

    node = shutil.which("node")
    if not node:
        parser.exit(1, "缺少 Node.js。API 验收包含必跑的小程序逻辑测试。\n")

    source_env = dict(os.environ, PYTHONUTF8="1", PYTHONDONTWRITEBYTECODE="1", TEST_PYTHON=sys.executable)
    compiler_dir = args.wechat_tools or os.environ.get("TAKEOUT_WECHAT_TOOLS")
    try:
        print("检查源码和小程序页面结构", flush=True)
        app_root, pages = check_sources(node)
        print("检查静态演示与源码一致性", flush=True)
        run(sys.executable, "export_demo.py", "--check", env=source_env)

        print("运行 API、小程序逻辑、并发接单和运维恢复测试", flush=True)
        check_api_and_recovery()

        if args.core:
            print("按 --core 运行，本次未运行浏览器回归。", flush=True)
        else:
            print("运行手机尺寸和派送工作台浏览器回归", flush=True)
            run(node, "tests/browser.mjs", env=source_env)

        if compiler_dir:
            print("运行微信 WXML/WXSS 编译检查", flush=True)
            check_wechat_compiler(Path(compiler_dir), app_root, pages)
        else:
            print("本次未运行微信编译器。配置 --wechat-tools 或 TAKEOUT_WECHAT_TOOLS 可加入验收。")
    except (OSError, ValueError, KeyError, subprocess.CalledProcessError) as error:
        parser.exit(1, f"验收失败：{error}\n")

    print("本次启用的自动验收全部通过。")


if __name__ == "__main__":
    main()
