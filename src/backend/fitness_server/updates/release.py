import base64
import json
import os
import re
import stat
from hashlib import sha256
from pathlib import Path


CHANNEL = "android-daily"
DIGEST = re.compile(r"[a-f0-9]{64}")
MANIFEST_LIMIT = 16 * 1024
PAYLOAD_FIELDS = {
    "schema", "channel", "webVersion", "nativeMin", "nativeMax", "webSha256", "webBytes",
    "nativeVersion", "nativeLabel", "apkSha256", "apkBytes",
}


class InvalidRelease(ValueError):
    pass


def android_release_directory():
    override = os.getenv("FITNESS_ANDROID_RELEASE_DIR")
    path = Path(override).expanduser() if override else Path.home() / ".local/share/fitness-coach/android-releases"
    return path.absolute()


def json_bytes(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def decode_manifest(manifest):
    try:
        envelope = json.loads(manifest.decode("utf-8"))
        if not isinstance(envelope, dict) or envelope.keys() != {"payload", "signature"}:
            raise InvalidRelease("Invalid manifest envelope")
        payload = base64.b64decode(envelope["payload"], validate=True)
        signature = base64.b64decode(envelope["signature"], validate=True)
        release = json.loads(payload.decode("utf-8"))
    except (TypeError, ValueError, RecursionError) as error:
        raise InvalidRelease("Invalid manifest encoding") from error
    if not signature:
        raise InvalidRelease("Missing manifest signature")
    validate_payload(release)
    return release, payload, signature


def validate_payload(release):
    if not isinstance(release, dict) or release.keys() != PAYLOAD_FIELDS:
        raise InvalidRelease("Invalid manifest fields")
    if type(release["schema"]) is not int or release["schema"] != 1 or release["channel"] != CHANNEL:
        raise InvalidRelease("Unsupported schema or channel")
    for name in ("webVersion", "nativeMin", "nativeMax", "nativeVersion", "webBytes", "apkBytes"):
        value = release[name]
        if type(value) is not int or not 1 <= value <= 2_147_483_647:
            raise InvalidRelease(f"Invalid {name}")
    if not release["nativeMin"] <= release["nativeVersion"] <= release["nativeMax"]:
        raise InvalidRelease("The offered APK version must support the web release")
    label = release["nativeLabel"]
    if not isinstance(label, str) or not label.strip() or len(label) > 80 or not label.isprintable():
        raise InvalidRelease("Invalid nativeLabel")
    for name in ("webSha256", "apkSha256"):
        if not isinstance(release[name], str) or not DIGEST.fullmatch(release[name]):
            raise InvalidRelease(f"Invalid {name}")


def require_directory(path):
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode):
        raise InvalidRelease("Invalid release directory")
    return info


def open_regular(path):
    if not stat.S_ISREG(path.lstat().st_mode):
        raise InvalidRelease("Invalid release file")
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    descriptor = os.open(path, flags)
    if not stat.S_ISREG(os.fstat(descriptor).st_mode):
        os.close(descriptor)
        raise InvalidRelease("Invalid release file")
    return os.fdopen(descriptor, "rb")


def read_manifest(directory):
    require_directory(directory)
    with open_regular(directory / "manifest.json") as source:
        manifest = source.read(MANIFEST_LIMIT + 1)
    if len(manifest) > MANIFEST_LIMIT:
        raise InvalidRelease("Manifest is too large")
    return manifest


def artifact(directory, collection, filename):
    require_directory(directory)
    folder = directory / collection
    require_directory(folder)
    path = folder / filename
    with open_regular(path) as source:
        info = os.fstat(source.fileno())
    if not info.st_size:
        raise InvalidRelease("Empty release artifact")
    return path, info


def current_artifact(directory, release, collection, field, suffix):
    digest = release[f"{field}Sha256"]
    try:
        path, info = artifact(directory, collection, f"{digest}.{suffix}")
    except FileNotFoundError as error:
        raise InvalidRelease("Missing current release artifact") from error
    if info.st_size != release[f"{field}Bytes"]:
        raise InvalidRelease("Wrong current release artifact size")
    return path, info


def current_installation(directory):
    release, _, _ = decode_manifest(read_manifest(directory))
    path, info = current_artifact(directory, release, "packages", "apk", "apk")
    return release, path, info


def file_hash(source):
    digest = sha256()
    for block in iter(lambda: source.read(1024 * 1024), b""):
        digest.update(block)
    return digest.hexdigest()
