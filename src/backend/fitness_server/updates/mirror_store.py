import json
import os
import re
from tempfile import NamedTemporaryFile
from urllib.parse import urljoin, urlsplit

from .publish import sync_directory
from .release import DIGEST, InvalidRelease, json_bytes, open_regular, require_directory


MIRROR_FILE = "mirrors.json"
MIRROR_FILE_LIMIT = 1024 * 1024
URL_LIMIT = 8192
URL_CHARACTERS = re.compile(r"(?:[A-Za-z0-9._~:/?\[\]@!$&'()*+,;=-]|%[A-Fa-f0-9]{2})+")


def valid_url_characters(url):
    return isinstance(url, str) and len(url) <= URL_LIMIT and URL_CHARACTERS.fullmatch(url) is not None


def check_https_url(url, *, permanent=False):
    if not valid_url_characters(url):
        raise InvalidRelease("Expected a public HTTPS mirror URL")
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError as error:
        raise InvalidRelease("Invalid HTTPS mirror URL") from error
    if parts.scheme != "https" or not parts.hostname or parts.username is not None or "%" in parts.netloc or port == 0:
        raise InvalidRelease("Expected an HTTPS mirror URL without credentials")
    if permanent and "?" in url:
        raise InvalidRelease("Use the permanent asset URL without query parameters")
    return url


def redirect_https_url(url, location):
    if not valid_url_characters(location):
        raise InvalidRelease("Invalid mirror redirect URL")
    if location.startswith("//"):
        location = f"https:{location}"
    elif not urlsplit(location).scheme:
        location = urljoin(url, location)
    return check_https_url(location)


def read_mirrors(directory):
    require_directory(directory)
    try:
        with open_regular(directory / MIRROR_FILE) as source:
            content = source.read(MIRROR_FILE_LIMIT + 1)
            info = os.fstat(source.fileno())
    except FileNotFoundError:
        return {}, None
    if len(content) > MIRROR_FILE_LIMIT:
        raise InvalidRelease("Android mirror map is too large")
    try:
        mirrors = json.loads(content.decode("utf-8"))
    except (ValueError, RecursionError) as error:
        raise InvalidRelease("Invalid Android mirror map") from error
    if not isinstance(mirrors, dict):
        raise InvalidRelease("Invalid Android mirror map")
    for digest, url in mirrors.items():
        if not DIGEST.fullmatch(digest):
            raise InvalidRelease("Invalid Android mirror digest")
        check_https_url(url, permanent=True)
    return mirrors, (info.st_ino, info.st_mtime_ns, info.st_ctime_ns)


def available_mirrors(directory):
    try:
        mirrors, _ = read_mirrors(directory)
    except (OSError, InvalidRelease):
        return {}
    return mirrors


def mirror_url(directory, digest):
    return available_mirrors(directory).get(digest)


def write_mirrors(directory, mirrors):
    content = json_bytes(mirrors)
    if len(content) > MIRROR_FILE_LIMIT:
        raise InvalidRelease("Android mirror map is too large")
    with NamedTemporaryFile(prefix=".mirrors-", dir=directory, delete=False) as pending:
        path = directory / pending.name
        try:
            pending.write(content)
            pending.flush()
            os.fsync(pending.fileno())
            os.replace(path, directory / MIRROR_FILE)
        finally:
            path.unlink(missing_ok=True)
    sync_directory(directory)
