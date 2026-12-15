import re
from contextlib import contextmanager
from struct import error as StructError, unpack_from
from zipfile import ZipFile

from .release import InvalidRelease, file_hash


ANDROID_NS = "http://schemas.android.com/apk/res/android"
APPLICATION_ID = "app.fitnesscoach.mobile"
PUBLIC_KEY_ENTRY = "res/raw/fitness_updates_public.der"
SHORTENED_KEY_ENTRY = re.compile(r"res/[a-zA-Z0-9_-]+\.der")
WEB_PREFIX = "assets/public/"
CAPACITOR_EMPTY_FILES = {"cordova.js", "cordova_plugins.js"}
WEB_ASSET_REUSE_MIN_NATIVE = 10
WEB_ASSET_REUSE_MARKER = "assets/fitness-apk-assets-v1.txt"
WEB_ASSET_REUSE_HEADER = b"fitness-apk-assets-v1\n"


def xml_chunks(content, start, end):
    while start < end:
        if end - start < 8:
            raise InvalidRelease("Truncated APK manifest section")
        kind, header_size, section_size = unpack_from("<HHI", content, start)
        if not 8 <= header_size <= section_size <= end - start:
            raise InvalidRelease("Invalid APK manifest section")
        yield kind, start, start + header_size, start + section_size
        start += section_size


def string_pool(content, start, header_end, end):
    if header_end - start < 28:
        raise InvalidRelease("Invalid APK manifest string table")
    count, style_count, flags, strings_start, styles_start = unpack_from("<IIIII", content, start + 8)
    strings_start += start
    strings_end = start + styles_start if styles_start else end
    if not header_end + (count + style_count) * 4 <= strings_start <= strings_end <= end:
        raise InvalidRelease("Invalid APK manifest string table offsets")

    def string(index):
        if index == 0xFFFFFFFF:
            return None
        if not 0 <= index < count:
            raise InvalidRelease("Invalid APK manifest string index")
        offset = strings_start + unpack_from("<I", content, header_end + index * 4)[0]
        if offset >= strings_end:
            raise InvalidRelease("Invalid APK manifest string offset")
        try:
            if flags & 0x100:
                # UTF-8 strings carry both a UTF-16 character count and a UTF-8 byte count.
                offset += 2 if content[offset] & 0x80 else 1
                length = content[offset]
                offset += 1
                if length & 0x80:
                    length = ((length & 0x7F) << 8) | content[offset]
                    offset += 1
                encoding, terminator = "utf-8", b"\0"
            else:
                length = unpack_from("<H", content, offset)[0]
                offset += 2
                if length & 0x8000:
                    length = ((length & 0x7FFF) << 16) | unpack_from("<H", content, offset)[0]
                    offset += 2
                length *= 2
                encoding, terminator = "utf-16le", b"\0\0"
            if offset + length + len(terminator) > strings_end:
                raise InvalidRelease("Truncated APK manifest string")
            if content[offset + length:offset + length + len(terminator)] != terminator:
                raise InvalidRelease("Unterminated APK manifest string")
            return content[offset:offset + length].decode(encoding)
        except (IndexError, UnicodeError, StructError) as error:
            raise InvalidRelease("Invalid APK manifest string") from error

    return string


def manifest_attributes(content):
    # Android packages store AndroidManifest.xml as an Android resource XML document.
    root = list(xml_chunks(content, 0, len(content)))
    if len(root) != 1 or root[0][0] != 0x0003:
        raise InvalidRelease("APK has no binary Android manifest")
    string = None
    for kind, start, header_end, end in xml_chunks(content, root[0][2], root[0][3]):
        if kind == 0x0001:
            string = string_pool(content, start, header_end, end)
        if kind != 0x0102:
            continue
        if string is None or header_end - start < 16 or end - header_end < 20:
            raise InvalidRelease("Invalid APK manifest root")
        namespace, name, offset, size, count = unpack_from("<IIHHH", content, header_end)
        if string(namespace) is not None or string(name) != "manifest":
            raise InvalidRelease("Invalid APK manifest root element")
        if offset < 20 or size < 20 or header_end + offset + size * count > end:
            raise InvalidRelease("Invalid APK manifest attributes")
        attributes = {}
        for index in range(count):
            namespace, name, _, _, _, kind, value = unpack_from("<IIIHBBI", content, header_end + offset + index * size)
            key = (string(namespace), string(name))
            if key in attributes:
                raise InvalidRelease("Duplicate APK manifest attribute")
            if kind == 0x03:
                attributes[key] = string(value)
            elif kind in (0x10, 0x11):
                attributes[key] = value
            else:
                attributes[key] = None
        return attributes
    raise InvalidRelease("Missing APK manifest root element")


def bounded_entry(archive, name, limit):
    try:
        info = archive.getinfo(name)
    except KeyError as error:
        raise InvalidRelease(f"Missing APK entry {name}") from error
    if not 0 < info.file_size <= limit:
        raise InvalidRelease(f"Invalid APK entry {name}")
    return archive.read(info)


def check_embedded_key(archive, entries, public_key):
    key_path = PUBLIC_KEY_ENTRY
    if key_path not in archive.namelist():
        # AAPT2 shortens release resource paths while retaining the extension.
        possible_keys = [entry.filename for entry in entries if SHORTENED_KEY_ENTRY.fullmatch(entry.filename)]
        if len(possible_keys) != 1:
            raise InvalidRelease("Expected one shortened APK update public key resource")
        key_path = possible_keys[0]
    if bounded_entry(archive, key_path, 16 * 1024) != public_key:
        raise InvalidRelease("APK update public key does not match the requested key")


def apk_version(archive):
    manifest = manifest_attributes(bounded_entry(archive, "AndroidManifest.xml", 1024 * 1024))
    if manifest.get((None, "package")) != APPLICATION_ID:
        raise InvalidRelease("APK application ID does not match Fitness Coach")
    if manifest.get((ANDROID_NS, "versionCodeMajor"), 0) != 0:
        raise InvalidRelease("APK versionCodeMajor is unsupported")
    return manifest.get((ANDROID_NS, "versionCode")), manifest.get((ANDROID_NS, "versionName"))


@contextmanager
def inspect_apk(path, native_version, native_label, public_key):
    with ZipFile(path) as archive:
        entries = archive.infolist()
        if len(entries) != len({entry.filename for entry in entries}):
            raise InvalidRelease("APK contains duplicate entries")
        version, label = apk_version(archive)
        if version != native_version:
            raise InvalidRelease("APK versionCode does not match nativeVersion")
        if label != native_label:
            raise InvalidRelease("APK versionName does not match nativeLabel")
        check_embedded_key(archive, entries, public_key)
        yield archive


def supports_web_asset_reuse(archive, native_min, native_max, native_version):
    if native_min != native_max or native_min != native_version or native_version < WEB_ASSET_REUSE_MIN_NATIVE:
        return False
    try:
        marker = archive.getinfo(WEB_ASSET_REUSE_MARKER)
    except KeyError:
        return False
    return marker.file_size == len(WEB_ASSET_REUSE_HEADER) and archive.read(marker) == WEB_ASSET_REUSE_HEADER


def matches_web_asset(archive, name, size, digest):
    try:
        entry = archive.getinfo(WEB_PREFIX + name)
    except KeyError:
        return False
    if entry.file_size != size:
        return False
    with archive.open(entry) as source:
        return file_hash(source) == digest


def check_embedded_web_assets(archive, built_web_assets):
    web_assets = {}
    for entry in archive.infolist():
        if not entry.filename.startswith(WEB_PREFIX) or entry.is_dir():
            continue
        name = entry.filename.removeprefix(WEB_PREFIX)
        if name in CAPACITOR_EMPTY_FILES and entry.file_size == 0:
            continue
        if name not in built_web_assets or entry.file_size != built_web_assets[name][0]:
            raise InvalidRelease(f"APK has an unexpected or changed web asset {name}")
        with archive.open(entry) as source:
            web_assets[name] = (entry.file_size, file_hash(source))
    if web_assets != built_web_assets:
        raise InvalidRelease("APK embedded web assets do not match the production dist build")
