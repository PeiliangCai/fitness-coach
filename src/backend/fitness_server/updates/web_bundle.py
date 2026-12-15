import os
import stat
from hashlib import sha256
from html.parser import HTMLParser
from pathlib import PurePosixPath
from urllib.parse import urlsplit
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

from .apk import WEB_ASSET_REUSE_HEADER, matches_web_asset
from .release import InvalidRelease, open_regular, require_directory


MIB = 1024 * 1024
WEB_ZIP_LIMIT = 64 * MIB
WEB_TOTAL_LIMIT = 128 * MIB
WEB_FILE_LIMIT = 64 * MIB
WEB_ENTRY_LIMIT = 2048
WEB_ASSET_REUSE_ENTRY = "fitness-apk-assets.tsv"
WEB_ASSET_REUSE_LIMIT = 512 * 1024
IMAGE_EXTENSIONS = {".avif", ".gif", ".ico", ".jpeg", ".jpg", ".png", ".svg", ".webp"}
FONT_EXTENSIONS = {".otf", ".ttf", ".woff", ".woff2"}
AUDIO_EXTENSIONS = {".m4a", ".mp3", ".wav"}
VIDEO_EXTENSIONS = {".mp4"}
ASSET_EXTENSIONS = {
    "assets": IMAGE_EXTENSIONS | FONT_EXTENSIONS | AUDIO_EXTENSIONS | VIDEO_EXTENSIONS | {".css", ".js", ".mjs", ".wasm"},
    "images": IMAGE_EXTENSIONS,
    "fonts": FONT_EXTENSIONS,
}
REUSABLE_EXTENSIONS = {
    "assets": (IMAGE_EXTENSIONS - {".svg"}) | FONT_EXTENSIONS | AUDIO_EXTENSIONS | VIDEO_EXTENSIONS,
    "images": IMAGE_EXTENSIONS - {".svg"},
    "fonts": FONT_EXTENSIONS,
}


class EntryAssets(HTMLParser):
    def __init__(self):
        super().__init__()
        self.scripts = set()
        self.styles = set()

    def handle_starttag(self, tag, attributes):
        attributes = dict(attributes)
        if tag == "script" and attributes.get("src"):
            self.scripts.add(self.asset_path(attributes["src"]))
        if tag == "link" and attributes.get("href"):
            roles = (attributes.get("rel") or "").lower().split()
            if "stylesheet" in roles:
                self.styles.add(self.asset_path(attributes["href"]))
            if "modulepreload" in roles:
                self.scripts.add(self.asset_path(attributes["href"]))

    @staticmethod
    def asset_path(url):
        parts = urlsplit(url)
        if parts.scheme or parts.netloc or url.startswith("//"):
            raise InvalidRelease("Production index.html must use bundled scripts and styles")
        return parts.path.removeprefix("/").removeprefix("./")


def source_assets(dist):
    require_directory(dist)
    paths = {}
    file_names = set()
    for path in dist.rglob("*"):
        name = path.relative_to(dist).as_posix()
        parts = PurePosixPath(name).parts
        if any(part.startswith(".") or not part.isprintable() or any(char in part for char in "\\:") for part in parts):
            raise InvalidRelease(f"Unsupported web asset path {name}")
        if len(parts) > 32 or len(name.encode("utf-16le")) > 2048:
            raise InvalidRelease(f"Unsupported web asset path {name}")
        mode = path.lstat().st_mode
        if stat.S_ISDIR(mode) and parts[0] in ASSET_EXTENSIONS:
            continue
        allowed_file = name in {"index.html", "fonts/Barlow-Condensed-OFL.txt"}
        allowed_asset = len(parts) > 1 and path.suffix.lower() in ASSET_EXTENSIONS.get(parts[0], ())
        if not stat.S_ISREG(mode) or not (allowed_file or allowed_asset):
            raise InvalidRelease(f"Unexpected web build entry {name}")
        if name.casefold() in file_names:
            raise InvalidRelease(f"Duplicate web asset path {name}")
        paths[name] = path
        file_names.add(name.casefold())
        if len(paths) > WEB_ENTRY_LIMIT:
            raise InvalidRelease("Web bundle contains too many assets")
    if "index.html" not in paths:
        raise InvalidRelease("Production dist is missing index.html")
    return paths


def validate_entry_page(index, assets):
    entry = EntryAssets()
    try:
        entry.feed(index.decode("utf-8"))
        entry.close()
    except (UnicodeError, ValueError) as error:
        raise InvalidRelease("Invalid production index.html") from error
    if not entry.scripts or not entry.styles:
        raise InvalidRelease("Production index.html is missing compiled scripts or styles")
    for name in entry.scripts | entry.styles:
        if name not in assets or not assets[name][0]:
            raise InvalidRelease(f"Missing or empty web asset {name} referenced by index.html")


def write_web_entry(archive, name, content):
    entry = ZipInfo(name)
    entry.create_system = 3
    entry.external_attr = (stat.S_IFREG | 0o644) << 16
    archive.writestr(entry, content, compress_type=ZIP_DEFLATED, compresslevel=9)


def build_web_bundle(dist, destination, reusable_apk=None):
    paths = source_assets(dist)
    assets = {}
    total_bytes = 0
    retained = bytearray(WEB_ASSET_REUSE_HEADER)
    with destination.open("xb") as output:
        os.fchmod(output.fileno(), 0o600)
        with ZipFile(output, "w") as archive:
            for name, path in sorted(paths.items()):
                with open_regular(path) as source:
                    limit = min(WEB_FILE_LIMIT, WEB_TOTAL_LIMIT - total_bytes)
                    content = source.read(limit + 1)
                if len(content) > limit:
                    raise InvalidRelease("Web bundle assets exceed the Android extraction limits")
                size, digest = len(content), sha256(content).hexdigest()
                total_bytes += size
                assets[name] = (size, digest)
                if name == "index.html":
                    index = content
                if reusable_apk is not None and path.suffix.lower() in REUSABLE_EXTENSIONS.get(name.split("/", 1)[0], ()):
                    row = f"{name}\t{size}\t{digest}\n".encode("utf-8")
                    if len(retained) + len(row) <= WEB_ASSET_REUSE_LIMIT and matches_web_asset(reusable_apk, name, size, digest):
                        retained.extend(row)
                        continue
                write_web_entry(archive, name, content)
            if retained != WEB_ASSET_REUSE_HEADER:
                write_web_entry(archive, WEB_ASSET_REUSE_ENTRY, retained)
        output.flush()
        os.fsync(output.fileno())
    validate_entry_page(index, assets)
    if destination.stat().st_size > WEB_ZIP_LIMIT:
        raise InvalidRelease("Web bundle ZIP exceeds the Android download limit")
    return assets
