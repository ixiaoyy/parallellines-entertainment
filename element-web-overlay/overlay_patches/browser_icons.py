"""Override browser and install icons without touching Element's in-app branding."""

import json
from pathlib import Path
import re

from .common import OVERLAY, WEB, source_file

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
    # Webpack 已把 res/media 按原路径复制进产物；新增版本化名称不会碰原生图标文件。
    for size in ICON_SIZES:
        name = f"icon-{size}.png"
        additions[Path("apps/web/res") / ASSET_PATH / name] = (OVERLAY / ASSET_PATH / name).read_bytes()
