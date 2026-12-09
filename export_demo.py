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


def main():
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
    page = page.replace("</body>", "\n".join(scripts) + "\n</body>")
    target = ROOT / "docs/index.html"
    target.parent.mkdir(exist_ok=True)
    target.write_text(page, encoding="utf-8")
    print(target)


if __name__ == "__main__":
    main()
