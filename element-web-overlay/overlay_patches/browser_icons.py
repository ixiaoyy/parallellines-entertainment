"""Override browser and install icons without touching Element's in-app branding."""

import hashlib
import json
from pathlib import Path
import re

from .common import OVERLAY, WEB, replace_once, source_file

ASSET_PATH = "media/pingx-icons"
ICON_SIZES = (96, 180, 192, 512)


def browser_icons(source, replacements, additions):
    """校验原生图标链接后替换浏览器入口；原清单只换 icons，保留名称和启动行为。"""
    page = WEB + "vector/index.html"
    html = replacements[page]
    original = re.compile(r'^    <link rel="(?:icon|apple-touch-icon)"[^\n]*>\n', re.MULTILINE)
    if len(original.findall(html)) != 7:
        raise ValueError("unexpected Element browser icon links")
    links = (
        f'    <link rel="icon" type="image/png" sizes="96x96" href="/{ASSET_PATH}/icon-96.png">\n'
        f'    <link rel="apple-touch-icon" sizes="180x180" href="/{ASSET_PATH}/icon-180.png">\n'
    )
    replacements[page] = original.sub("", html)
    # 替换原有链接，不更改 Element 界面标志、应用安装标识或发布缓存管理。
    anchor = '    <link rel="manifest" href="manifest.json">'
    if replacements[page].count(anchor) != 1:
        raise ValueError("unexpected Element install manifest link")
    replacements[page] = replacements[page].replace(anchor, links + anchor, 1)
    manifest_path = "apps/web/res/manifest.json"
    manifest = json.loads(source_file(source, manifest_path))
    manifest["icons"] = [
        {"src": f"/{ASSET_PATH}/icon-{size}.png", "sizes": f"{size}x{size}", "type": "image/png", "purpose": "any"}
        for size in (192, 512)
    ]
    replacements[manifest_path] = json.dumps(manifest, ensure_ascii=False, indent=4) + "\n"
    # 图标换版必须生成新批次，避免原子发布把更新后的资源写进旧批次目录。
    digest = hashlib.sha256()
    for size in ICON_SIZES:
        name = f"icon-{size}.png"
        asset = (OVERLAY / ASSET_PATH / name).read_bytes()
        additions[Path("apps/web/res") / ASSET_PATH / name] = asset
        digest.update(asset)
    webpack = "apps/web/webpack.config.ts"
    replacements[webpack] = replace_once(
        source_file(source, webpack), "        output: {\n",
        f'        output: {{\n            hashSalt: "pingx-browser-icons-v1-{digest.hexdigest()}",\n',
        webpack,
    )


def package_browser_icons(webapp):
    """把图标和清单放进自动发布已经接收的同批 bundles，入口只引用随包发布的文件。"""
    entry = webapp / "index.html"
    html = entry.read_text(encoding="utf-8")
    groups = set(re.findall(r"bundles/([a-f0-9]{20})/", html))
    if len(groups) != 1:
        raise ValueError("expected one Element bundle for browser icons")
    relative = f"bundles/{groups.pop()}/pingx-icons"
    for size in (96, 180):
        name = f"icon-{size}.png"
        html = replace_once(html, f'href="/{ASSET_PATH}/{name}"', f'href="/{relative}/{name}"', str(entry))
    html = replace_once(html, 'href="manifest.json"', f'href="/{relative}/manifest.json"', str(entry))
    manifest = json.loads((webapp / "manifest.json").read_text(encoding="utf-8"))
    if manifest.get("start_url") != "index.html" or len(manifest.get("icons", [])) != 2:
        raise ValueError("unexpected Element browser install manifest")
    # 清单从根目录移入版本目录，启动地址改为同一入口的绝对路径。
    manifest["start_url"] = "/index.html"
    for icon, size in zip(manifest["icons"], (192, 512), strict=True):
        if icon.get("src") != f"/{ASSET_PATH}/icon-{size}.png":
            raise ValueError("unexpected Element install icon path")
        icon["src"] = f"/{relative}/icon-{size}.png"
    target = webapp / relative
    target.mkdir()
    for size in ICON_SIZES:
        name = f"icon-{size}.png"
        asset = (webapp / ASSET_PATH / name).read_bytes()
        if asset != (OVERLAY / ASSET_PATH / name).read_bytes():
            raise ValueError(f"unexpected browser icon bytes: {name}")
        (target / name).write_bytes(asset)
    (target / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False) + "\n", encoding="utf-8")
    entry.write_text(html, encoding="utf-8")
