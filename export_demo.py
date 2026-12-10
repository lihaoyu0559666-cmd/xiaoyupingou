import argparse
from pathlib import Path


ROOT = Path(__file__).resolve().parent
ASSETS = (
    ('<link rel="stylesheet" href="assets/style.css">', "style", "web/assets/style.css"),
    ('<script defer src="../wechat/miniprogram/services/delivery.js"></script>',
     "script", "wechat/miniprogram/services/delivery.js"),
    ('<script defer src="assets/shared.js"></script>', "script", "web/assets/shared.js"),
    ('<script defer src="assets/demo.js"></script>', "script", "web/assets/demo.js"),
    ('<script defer src="assets/order.js"></script>', "script", "web/assets/order.js"),
)


def render_demo():
    page = (ROOT / "web/order.html").read_text(encoding="utf-8")
    page = page.replace('<body class="customer-page">', '<body class="customer-page" data-standalone-demo>')
    scripts = []
    for marker, tag, path in ASSETS:
        if page.count(marker) != 1:
            raise ValueError(f"无法匹配演示页资源：{path}")
        content = (ROOT / path).read_text(encoding="utf-8").rstrip()
        block = f"<{tag}>\n{content}\n</{tag}>"
        if tag == "style":
            page = page.replace(marker, block)
        else:
            scripts.append(block)
            page = page.replace(f"  {marker}\n", "")
    return page.replace("</body>", "\n".join(scripts) + "\n</body>")


def main():
    parser = argparse.ArgumentParser(description="生成或核对静态演示页。")
    parser.add_argument("--check", action="store_true", help="核对演示页是否与源码一致")
    args = parser.parse_args()
    page = render_demo()
    target = ROOT / "docs/index.html"
    if args.check:
        if not target.is_file() or target.read_text(encoding="utf-8") != page:
            parser.exit(1, "演示页与源码不一致。请运行 python export_demo.py 更新。\n")
        print("演示页与源码一致。")
        return
    target.parent.mkdir(exist_ok=True)
    target.write_text(page, encoding="utf-8")
    print(target)


if __name__ == "__main__":
    main()
