#!/usr/bin/env python3
"""Build a Yandex Games compliant HTML5 ZIP archive from the Joker repository.

Applies the full landscape visual/runtime layers, injects the official relative
`/sdk.js` loader and `data-platform="yandex"` marker, strips non-web/dev files,
and validates filenames (ASCII-only, no spaces), asset references, and size.
"""

from __future__ import annotations

import argparse
import re
import zipfile
from html.parser import HTMLParser
from pathlib import Path

EXCLUDED_DIRS = {
    ".git",
    ".github",
    "android",
    "apk",
    "dist",
    "node_modules",
    "tools",
    "www",
    "__pycache__",
}

EXCLUDED_FILES = {
    "package.json",
    "package-lock.json",
    "capacitor.config.json",
    "android-release.json",
    "privacy.html",
    "rules/deal-animation-adapter.js",
    "icons/android-foreground-432.png",
}

EXCLUDED_SUFFIXES = {".md", ".txt", ".log", ".apk", ".aab", ".zip", ".py", ".pyc", ".ps1", ".bat", ".sh"}

LANDSCAPE_HEAD_LINKS = """    <link rel="stylesheet" href="android-table-v2.css?v=2" />
    <link rel="stylesheet" href="android-ui-v4.css?v=1" />
    <link rel="stylesheet" href="android-ui-v5.css?v=1" />
    <link rel="stylesheet" href="android-ui-v6.css?v=1" />
    <link rel="stylesheet" href="android-ui-v7.css?v=2" />
    <link rel="stylesheet" href="android-motion-v2.css?v=2" />
    <link rel="stylesheet" href="android-fullscreen.css?v=1" />
    <link rel="stylesheet" href="android-ui-v8.css?v=2" />
    <link rel="stylesheet" href="android-ui-v9.css?v=2" />
    <link rel="stylesheet" href="android-ui-v10.css?v=3" />
    <link rel="stylesheet" href="android-ui-v11.css?v=4" />
    <link rel="stylesheet" href="android-ui-v12.css?v=3" />
    <link rel="stylesheet" href="yandex-games-polish.css?v=1" />"""

LANDSCAPE_BODY_SCRIPTS = """    <script src="android-opponent-hands.js?v=3"></script>
    <script src="android-menu-motion.js?v=2"></script>
    <script src="android-runtime-polish.js?v=5"></script>
    <script src="android-runtime-v2.js?v=4"></script>
    <script src="android-joker-v10.js?v=2"></script>
    <script src="android-runtime-v11.js?v=5"></script>
    <script src="android-v12.js?v=4"></script>
    <script src="android-v14.js?v=3"></script>
    <script src="android-v15.js?v=5"></script>
    <script src="android-deal-2026.js?v=20260715-2"></script>
    <script src="yandex-games-bridge.js?v=1"></script>"""

SAFE_REL_PATH_RE = re.compile(r"^[A-Za-z0-9._/\-]+$")
MAX_UNCOMPRESSED_BYTES = 95 * 1024 * 1024  # Yandex limit is 100 MB


class AssetParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.assets: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        attr_map = dict(attrs)
        if tag == "script" and attr_map.get("src"):
            self.assets.append(attr_map["src"])
        elif tag == "link" and attr_map.get("href"):
            self.assets.append(attr_map["href"])
        elif tag == "img" and attr_map.get("src"):
            self.assets.append(attr_map["src"])


def build_yandex_index_html(source_html: str) -> str:
    html = source_html
    html = html.replace('<html lang="ru">', '<html lang="ru" data-platform="yandex">', 1)
    html = html.replace(
        "<title>Joker Table</title>",
        '<title>Джокер — Карточная игра</title>\n    <script src="/sdk.js"></script>',
        1,
    )
    html = html.replace(
        "width=device-width, initial-scale=1.0",
        "width=device-width, initial-scale=1.0, viewport-fit=cover, user-scalable=no, maximum-scale=1.0",
        1,
    )
    html = html.replace("web-table-polish.css?v=4", "web-table-polish.css?v=19")
    html = html.replace("game-emotions.js?v=2", "game-emotions.js?v=3")
    html = html.replace("table-language.js?v=4", "table-language.js?v=5")

    # Move yandex-games-polish.css and yandex-games-bridge.js after all landscape layers.
    html = html.replace('    <link rel="stylesheet" href="yandex-games-polish.css?v=1" />\r\n', "")
    html = html.replace('    <link rel="stylesheet" href="yandex-games-polish.css?v=1" />\n', "")
    html = html.replace('    <script src="yandex-games-bridge.js?v=1"></script>\r\n', "")
    html = html.replace('    <script src="yandex-games-bridge.js?v=1"></script>\n', "")

    if "</head>" not in html or "</body>" not in html:
        raise RuntimeError("index.html is missing </head> or </body>")

    html = html.replace("</head>", f"{LANDSCAPE_HEAD_LINKS}\n  </head>", 1)
    html = html.replace("</body>", f"{LANDSCAPE_BODY_SCRIPTS}\n  </body>", 1)
    return html


def should_include(rel_posix: str, path: Path) -> bool:
    parts = rel_posix.split("/")
    if any(part in EXCLUDED_DIRS or part.startswith(".") for part in parts):
        return False
    if rel_posix in EXCLUDED_FILES:
        return False
    if path.suffix.lower() in EXCLUDED_SUFFIXES:
        return False
    return True


def build_zip(root: Path, output_zip: Path, staging_dir: Path | None = None) -> dict:
    index_src = root / "index.html"
    if not index_src.is_file():
        raise RuntimeError(f"index.html not found under {root}")

    yandex_html = build_yandex_index_html(index_src.read_text(encoding="utf-8"))

    collected: dict[str, bytes] = {"index.html": yandex_html.encode("utf-8")}
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        rel_posix = path.relative_to(root).as_posix()
        if rel_posix == "index.html":
            continue
        if not should_include(rel_posix, path):
            continue
        if not SAFE_REL_PATH_RE.fullmatch(rel_posix):
            raise RuntimeError(f"Unsafe Yandex ZIP path (non-ASCII or space): {rel_posix}")
        collected[rel_posix] = path.read_bytes()

    # Validate every referenced local asset in index.html exists in the ZIP (except /sdk.js).
    parser = AssetParser()
    parser.feed(yandex_html)
    missing: list[str] = []
    has_sdk_loader = False
    for ref in parser.assets:
        if ref == "/sdk.js":
            has_sdk_loader = True
            continue
        if ref.startswith(("http://", "https://", "data:", "//")):
            continue
        clean = ref.split("?", 1)[0].split("#", 1)[0].lstrip("/")
        if clean and clean not in collected:
            missing.append(ref)

    if not has_sdk_loader:
        raise RuntimeError('Yandex index.html is missing <script src="/sdk.js"></script>')
    if missing:
        raise RuntimeError("Missing assets in Yandex ZIP: " + ", ".join(missing))

    total_uncompressed = sum(len(data) for data in collected.values())
    if total_uncompressed > MAX_UNCOMPRESSED_BYTES:
        raise RuntimeError(f"Uncompressed size {total_uncompressed} exceeds Yandex limit")

    output_zip.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for rel_posix, data in sorted(collected.items()):
            zf.writestr(rel_posix, data)

    if staging_dir is not None:
        staging_dir.mkdir(parents=True, exist_ok=True)
        for rel_posix, data in sorted(collected.items()):
            target = staging_dir / rel_posix
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)

    return {
        "files": len(collected),
        "uncompressed_bytes": total_uncompressed,
        "zip_bytes": output_zip.stat().st_size,
        "output": str(output_zip),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Build Yandex Games ZIP archive")
    parser.add_argument("--root", default=".", help="Repository root directory")
    parser.add_argument("--out", default="dist/yandex/joker-yandex-games.zip", help="Output ZIP path")
    parser.add_argument("--staging", default="", help="Optional extracted staging directory for local preview")
    args = parser.parse_args()

    root = Path(args.root).resolve()
    out = Path(args.out)
    if not out.is_absolute():
        out = root / out
    staging = Path(args.staging).resolve() if args.staging else None

    result = build_zip(root, out, staging_dir=staging)
    print(
        f"Yandex Games ZIP ready: {result['output']} "
        f"({result['files']} files, {result['uncompressed_bytes'] / (1024 * 1024):.2f} MB uncompressed, "
        f"{result['zip_bytes'] / (1024 * 1024):.2f} MB zipped)"
    )


if __name__ == "__main__":
    main()
