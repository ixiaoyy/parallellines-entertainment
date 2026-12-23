#!/usr/bin/env python3
"""Reject Element releases whose entry point mixes JS and CSS builds."""

import argparse
import re
import sys
from html.parser import HTMLParser
from pathlib import Path

from overlay_patches.browser_icons import package_browser_icons


ASSET = re.compile(r"(?:\./)?bundles/([0-9a-f]{20})/([^/]+)\Z")


class EntryAssets(HTMLParser):
    def __init__(self):
        super().__init__()
        self.scripts = []
        self.stylesheets = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "script" and attrs.get("src"):
            match = ASSET.fullmatch(attrs["src"])
            if match and match[2] == "bundle.js":
                self.scripts.append(attrs["src"])
        if tag == "link" and "stylesheet" in (attrs.get("rel") or "").lower().split():
            href = attrs.get("href") or attrs.get("data-tavern-style") or ""
            match = ASSET.fullmatch(href)
            if match and match[2].endswith(".css"):
                self.stylesheets.append(href)


def check_index(index):
    assets = EntryAssets()
    assets.feed(index.read_text(encoding="utf-8"))
    if len(assets.scripts) != 1 or not assets.stylesheets:
        raise ValueError("Element entry point needs one bundle.js and bundled stylesheets")
    revision = ASSET.fullmatch(assets.scripts[0])[1]
    if any(ASSET.fullmatch(path)[1] != revision for path in assets.stylesheets):
        raise ValueError("Element entry point mixes script and stylesheet build IDs")
    names = [ASSET.fullmatch(path)[2] for path in assets.stylesheets]
    if "bundle.css" not in names or not any(name.startswith("theme-") for name in names):
        raise ValueError("Element entry point needs both base and theme CSS")
    for path in [*assets.scripts, *assets.stylesheets]:
        asset = index.parent / path
        if not asset.is_file() or asset.stat().st_size == 0:
            raise ValueError(f"Missing or empty Element asset: {path}")
    print(f"Element static assets aligned: {revision} ({len(names)} stylesheets)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("index", type=Path, help="built Element entry HTML")
    parser.add_argument("--package-browser-icons", action="store_true", help="add browser icons to the newly built cohort")
    args = parser.parse_args()
    try:
        if args.package_browser_icons:
            package_browser_icons(args.index.parent)
        check_index(args.index)
    except (OSError, ValueError) as error:
        sys.exit(str(error))
