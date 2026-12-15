import asyncio
import base64
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import unittest
from argparse import Namespace
from hashlib import sha256
from pathlib import Path
from struct import pack
from tempfile import TemporaryDirectory
from unittest.mock import patch
from zipfile import ZipFile

import httpx
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from fastapi.testclient import TestClient

from fitness_server.app import create_app
from fitness_server.settings import Settings
from fitness_server.updates.apk import ANDROID_NS, APPLICATION_ID, PUBLIC_KEY_ENTRY, WEB_ASSET_REUSE_HEADER, WEB_ASSET_REUSE_MARKER
from fitness_server.updates.mirrors import configure_mirrors
from fitness_server.updates.publish import publish_release
from fitness_server.updates.release import InvalidRelease, json_bytes
from fitness_server.updates.web_bundle import WEB_ASSET_REUSE_ENTRY


URL = "/api/v1/updates/android"
PUBLISH_SCRIPT = Path(__file__).resolve().parents[1] / "scripts/publish_android_release.py"
APK_MIRROR = "https://code.example/fitness/releases/download/v1/fitness-coach-1.1-2.apk"
WEB_MIRROR = "https://files.example/releases/v1/fitness-coach-web.zip"
GITHUB_DOWNLOAD_PAGE = "https://github.com/PeiliangCai/fitness-coach/releases/latest"
GITHUB_APK = f"{GITHUB_DOWNLOAD_PAGE}/download/fitness-coach.apk"


def mirror_download(request, content):
    requested = request.headers.get("range")
    if requested is None:
        return httpx.Response(200, headers={"Content-Length": str(len(content))}, stream=httpx.ByteStream(content))
    start, end = map(int, requested.removeprefix("bytes=").split("-"))
    fragment = content[start:end + 1]
    return httpx.Response(
        206, headers={"Content-Length": str(len(fragment)), "Content-Range": f"bytes {start}-{end}/{len(content)}"},
        stream=httpx.ByteStream(fragment),
    )


def mirror_transport(handler):
    client = httpx.AsyncClient
    return patch("fitness_server.updates.mirrors.httpx.AsyncClient", side_effect=lambda **options: client(
        transport=httpx.MockTransport(handler), **options,
    ))


def binary_manifest(version, label, package, *, utf8=True):
    strings = ("manifest", "package", package, ANDROID_NS, "versionCode", "versionName", label)
    pool_data = bytearray()
    offsets = []
    for value in strings:
        offsets.append(len(pool_data))
        if utf8:
            encoded = value.encode("utf-8")
            pool_data += bytes((len(value), len(encoded))) + encoded + b"\0"
        else:
            encoded = value.encode("utf-16le")
            pool_data += pack("<H", len(encoded) // 2) + encoded + b"\0\0"
    pool_data += b"\0" * (-len(pool_data) % 4)
    pool_start = 28 + 4 * len(offsets)
    pool = pack("<HHIIIIII", 1, 28, pool_start + len(pool_data), len(offsets), 0, 0x100 if utf8 else 0,
                pool_start, 0) + b"".join(pack("<I", offset) for offset in offsets) + pool_data

    # Indices refer to the string pool above. 0xFFFFFFFF represents an absent namespace or raw value.
    absent = 0xFFFFFFFF
    attributes = (
        pack("<IIIHBBI", absent, 1, 2, 8, 0, 0x03, 2),
        pack("<IIIHBBI", 3, 4, absent, 8, 0, 0x10, version),
        pack("<IIIHBBI", 3, 5, 6, 8, 0, 0x03, 6),
    )
    element = (
        pack("<HHIII", 0x0102, 16, 36 + 20 * len(attributes), 1, absent)
        + pack("<IIHHHHHH", absent, 0, 20, 20, len(attributes), 0, 0, 0)
        + b"".join(attributes)
    )
    end = pack("<HHIIIII", 0x0103, 16, 24, 1, absent, absent, 0)
    return pack("<HHI", 3, 8, 8 + len(pool) + len(element) + len(end)) + pool + element + end


def public_der(key):
    return key.public_key().public_bytes(serialization.Encoding.DER, serialization.PublicFormat.SubjectPublicKeyInfo)


@unittest.skipUnless(sys.platform == "linux" and shutil.which("openssl"), "requires Linux and OpenSSL")
class AndroidUpdatesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
        cls.other_key = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    def setUp(self):
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.dist = self.root / "dist"
        for directory in ("assets", "fonts", "images"):
            (self.dist / directory).mkdir(parents=True)
        (self.dist / "index.html").write_text(
            '<link rel="stylesheet" href="/assets/index.css"><script type="module" src="/assets/index.js"></script>',
            encoding="utf-8",
        )
        (self.dist / "assets/index.css").write_text("body { color: white; }", encoding="utf-8")
        (self.dist / "assets/index.js").write_text("console.log('web 1');", encoding="utf-8")
        (self.dist / "images/训练.webp").write_bytes(b"public image")
        (self.dist / "fonts/Barlow-Condensed-OFL.txt").write_text("public license", encoding="utf-8")
        self.public = self.root / "public.der"
        self.public.write_bytes(public_der(self.key))
        self.private = self.root / "private.pem"
        self.private.write_bytes(self.key.private_bytes(
            serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption(),
        ))
        self.directory = self.root / "releases"
        self.apk = self.make_apk("first.apk")

    def make_apk(self, name, *, native=2, label="1.1", package=APPLICATION_ID, key=None, key_entry=PUBLIC_KEY_ENTRY,
                 utf8=True, additional=None):
        path = self.root / name
        with ZipFile(path, "w") as apk:
            apk.writestr("AndroidManifest.xml", binary_manifest(native, label, package, utf8=utf8))
            apk.writestr(key_entry, public_der(key or self.key))
            for asset in self.dist.rglob("*"):
                if asset.is_file():
                    apk.writestr(f"assets/public/{asset.relative_to(self.dist).as_posix()}", asset.read_bytes())
            apk.writestr("assets/public/cordova.js", b"")
            apk.writestr("assets/public/cordova_plugins.js", b"")
            for entry, content in (additional or {}).items():
                apk.writestr(entry, content)
        return path

    def args(self, **overrides):
        return Namespace(**{
            "dist": self.dist, "apk": self.apk, "public_key": self.public, "private_key": self.private,
            "release_dir": self.directory, "web_version": 1, "native_version": 2, "native_label": "1.1",
            "native_min": 2, "native_max": 2, **overrides,
        })

    def client(self):
        settings = Settings("test", self.root / "isolated.sqlite3", android_release_dir=self.directory)
        return TestClient(create_app(settings), client=("127.0.0.1", 5040))

    def test_cli_publishes_signed_deterministic_release_and_retries_in_place(self):
        (self.dist / "assets" / "xiaota-test.m4a").write_bytes(b"bundled audio fixture")
        (self.dist / "assets" / "training-ink-test.mp4").write_bytes(b"bundled video fixture")
        self.apk = self.make_apk("with-media.apk")
        result = subprocess.run(
            [sys.executable, str(PUBLISH_SCRIPT), "--dist", str(self.dist), "--apk", str(self.apk),
             "--private-key", str(self.private), "--public-key", str(self.public), "--release-dir", str(self.directory),
             "--web-version", "1", "--native-min", "2", "--native-max", "2", "--native-version", "2",
             "--native-label", "1.1"],
            check=True, capture_output=True,
        )
        public_release = json.loads(result.stdout)
        manifest = self.directory / "manifest.json"
        envelope = json.loads(manifest.read_bytes())
        payload = base64.b64decode(envelope["payload"], validate=True)
        self.key.public_key().verify(base64.b64decode(envelope["signature"], validate=True), payload,
                                     padding.PKCS1v15(), hashes.SHA256())
        self.assertEqual(public_release, json.loads(payload))
        self.assertEqual((public_release["schema"], public_release["channel"], public_release["nativeLabel"]),
                         (1, "android-daily", "1.1"))
        self.assertEqual((public_release["webVersion"], public_release["nativeMin"], public_release["nativeMax"],
                          public_release["nativeVersion"]), (1, 2, 2, 2))
        bundle = self.directory / "bundles" / f'{public_release["webSha256"]}.zip'
        apk = self.directory / "packages" / f'{public_release["apkSha256"]}.apk'
        for file, digest_field, size_field in ((bundle, "webSha256", "webBytes"), (apk, "apkSha256", "apkBytes")):
            content = file.read_bytes()
            self.assertEqual((sha256(content).hexdigest(), len(content)),
                             (public_release[digest_field], public_release[size_field]))
            self.assertEqual(stat.S_IMODE(file.stat().st_mode), 0o600)
        self.assertEqual(stat.S_IMODE(self.directory.stat().st_mode), 0o700)
        with ZipFile(bundle) as archive:
            files = {p.relative_to(self.dist).as_posix(): p.read_bytes() for p in self.dist.rglob("*") if p.is_file()}
            self.assertEqual(archive.namelist(), sorted(files))
            self.assertEqual({name: archive.read(name) for name in archive.namelist()}, files)

        inode = manifest.stat().st_ino
        for asset in self.dist.rglob("*"):
            os.utime(asset, (1730000000, 1730000000))
        self.assertEqual(publish_release(self.args()), public_release)
        self.assertEqual(manifest.stat().st_ino, inode)
        rebuild = publish_release(self.args(release_dir=self.root / "rebuild"))
        self.assertEqual(rebuild, public_release)

    def test_compact_release_reconstructs_vite_from_the_exact_apk(self):
        retained = {
            "assets/music.mp3": b"music data",
            "assets/start.mp4": b"video data",
            "fonts/app.woff2": b"font data",
            "images/训练.webp": b"public image",
        }
        for name, content in retained.items():
            (self.dist / name).write_bytes(content)
        old_image = self.dist / "images/changed.webp"
        old_image.write_bytes(b"old image")
        (self.dist / "images/removed.webp").write_bytes(b"removed image")
        (self.dist / "images/mark.svg").write_bytes(b"<svg/>")
        (self.dist / "assets/worker.wasm").write_bytes(b"bundled wasm")
        self.apk = self.make_apk("with-reuse.apk", native=10, label="1.9",
                                 additional={WEB_ASSET_REUSE_MARKER: WEB_ASSET_REUSE_HEADER})
        options = {"native_min": 10, "native_max": 10, "native_version": 10, "native_label": "1.9"}
        first = publish_release(self.args(**options))

        (self.dist / "assets/index.js").write_text("console.log('web 2');", encoding="utf-8")
        old_image.write_bytes(b"new image")
        (self.dist / "images/new.webp").write_bytes(retained["images/训练.webp"])
        (self.dist / "images/removed.webp").unlink()
        updated = publish_release(self.args(web_version=2, **options))
        self.assertEqual(updated, publish_release(self.args(web_version=2, **options)))
        self.assertEqual(updated["apkSha256"], first["apkSha256"])
        self.assertNotEqual(updated["webSha256"], first["webSha256"])
        again = publish_release(self.args(web_version=3, **options))
        self.assertEqual(again["webSha256"], updated["webSha256"])

        bundle = self.directory / "bundles" / f'{updated["webSha256"]}.zip'
        with ZipFile(bundle) as archive, ZipFile(self.apk) as embedded:
            correct_metadata = WEB_ASSET_REUSE_HEADER + b"".join(
                f"{name}\t{len(content)}\t{sha256(content).hexdigest()}\n".encode("utf-8")
                for name, content in sorted(retained.items())
            )
            self.assertEqual(archive.read(WEB_ASSET_REUSE_ENTRY), correct_metadata)
            files = {name: archive.read(name) for name in archive.namelist() if name != WEB_ASSET_REUSE_ENTRY}
            self.assertEqual(files.keys() & retained.keys(), set())
            files.update({name: embedded.read(f"assets/public/{name}") for name in retained})
            self.assertEqual(files, {
                path.relative_to(self.dist).as_posix(): path.read_bytes() for path in self.dist.rglob("*") if path.is_file()
            })

    def test_compact_release_requires_exact_supported_native_and_marker(self):
        for case, native, minimum, maximum, marker in (
            ("older", 9, 9, 9, WEB_ASSET_REUSE_HEADER),
            ("absent", 10, 10, 10, None),
            ("different", 10, 10, 10, WEB_ASSET_REUSE_HEADER.replace(b"v1", b"v2")),
            ("older-compatible", 10, 9, 10, WEB_ASSET_REUSE_HEADER),
            ("newer-compatible", 10, 10, 11, WEB_ASSET_REUSE_HEADER),
        ):
            with self.subTest(case=case):
                additional = {WEB_ASSET_REUSE_MARKER: marker} if marker is not None else None
                apk = self.make_apk(f"{case}.apk", native=native, label="1.9", additional=additional)
                directory = self.root / case
                release = publish_release(self.args(apk=apk, release_dir=directory, native_version=native,
                                                    native_min=minimum, native_max=maximum, native_label="1.9"))
                with ZipFile(directory / "bundles" / f'{release["webSha256"]}.zip') as archive:
                    self.assertNotIn(WEB_ASSET_REUSE_ENTRY, archive.namelist())
                    self.assertEqual(archive.read("images/训练.webp"), b"public image")

    def test_compact_release_checks_all_embedded_assets_of_a_new_apk(self):
        self.apk = self.make_apk("new-native.apk", native=10, label="1.9",
                                 additional={WEB_ASSET_REUSE_MARKER: WEB_ASSET_REUSE_HEADER})
        (self.dist / "images/训练.webp").write_bytes(b"changed data")
        with self.assertRaisesRegex(InvalidRelease, "embedded web assets"):
            publish_release(self.args(native_min=10, native_max=10, native_version=10, native_label="1.9"))
        self.assertFalse((self.directory / "manifest.json").exists())

    def test_endpoints_are_public_and_deliver_head_and_range(self):
        release = publish_release(self.args())
        with self.client() as client:
            manifest = client.get(f"{URL}/manifest.json")
            self.assertEqual(manifest.status_code, 200)
            self.assertEqual(manifest.content, (self.directory / "manifest.json").read_bytes())
            self.assertEqual(manifest.headers["content-type"], "application/json")
            self.assertEqual(manifest.headers["cache-control"], "no-store")
            manifest_head = client.head(f"{URL}/manifest.json")
            self.assertEqual((manifest_head.status_code, manifest_head.content), (200, b""))
            self.assertEqual(int(manifest_head.headers["content-length"]), len(manifest.content))
            for path, filename, mime, cache in (
                ("install.apk", "fitness-coach-1.1-2.apk", "application/vnd.android.package-archive", "no-store"),
                ("install.apk?source=browser", "fitness-coach-1.1-2.apk", "application/vnd.android.package-archive", "no-store"),
                (f'downloads/fitness-coach-1.1-2-{release["apkSha256"]}.apk', "fitness-coach-1.1-2.apk",
                 "application/vnd.android.package-archive", "immutable"),
                (f'packages/{release["apkSha256"]}.apk', "fitness-coach.apk", "application/vnd.android.package-archive",
                 "immutable"),
                (f'bundles/{release["webSha256"]}.zip', "fitness-coach-web.zip", "application/zip", "immutable"),
            ):
                with self.subTest(path=path):
                    address = f"{URL}/{path}"
                    full, head = client.get(address), client.head(address)
                    self.assertEqual((full.status_code, head.status_code, head.content), (200, 200, b""))
                    self.assertEqual(full.headers["content-type"], mime)
                    self.assertEqual(full.headers["accept-ranges"], "bytes")
                    self.assertIn(cache, full.headers["cache-control"])
                    self.assertFalse(full.history)
                    self.assertEqual(full.headers["etag"], f'"{sha256(full.content).hexdigest()}"')
                    for response in (full, head):
                        self.assertEqual(response.headers["content-disposition"], f'attachment; filename="{filename}"')
                    self.assertEqual(int(head.headers["content-length"]), len(full.content))
                    ranged = client.get(address, headers={"Range": "bytes=5-15", "If-Range": head.headers["etag"]})
                    self.assertEqual((ranged.status_code, ranged.content), (206, full.content[5:16]))
                    self.assertEqual(ranged.headers["content-range"], f"bytes 5-15/{len(full.content)}")
                    unsatisfiable = client.get(address, headers={"Range": f"bytes={len(full.content)}-"})
                    self.assertEqual((unsatisfiable.status_code, unsatisfiable.headers["content-range"]),
                                     (416, f"bytes */{len(full.content)}"))

    def test_ota_and_new_native_release_preserve_previous_files(self):
        first = publish_release(self.args())
        earlier_apk = self.directory / "packages" / f'{first["apkSha256"]}.apk'
        earlier_url = f'{URL}/downloads/fitness-coach-1.1-2-{first["apkSha256"]}.apk'
        os.utime(earlier_apk, (1730000000, 1730000000))
        with self.client() as client:
            earlier_headers = client.head(f"{URL}/install.apk").headers
            (self.dist / "assets/index.js").write_text("console.log('web 2');", encoding="utf-8")
            ota = publish_release(self.args(web_version=2))
            self.assertNotEqual(ota["webSha256"], first["webSha256"])
            self.assertEqual(ota["apkSha256"], first["apkSha256"])
            install = client.get(f"{URL}/install.apk")
            self.assertEqual(install.content, self.apk.read_bytes())
            self.assertEqual(install.headers["content-disposition"], earlier_headers["content-disposition"])

            new_apk = self.make_apk("next.apk", native=3, label="1.2", key_entry="res/ZP.der", utf8=False)
            latest = publish_release(self.args(web_version=3, native_max=3, native_version=3,
                                               native_label="1.2", apk=new_apk))
            current_apk = self.directory / "packages" / f'{latest["apkSha256"]}.apk'
            os.utime(current_apk, (1730000000, 1730000000))
            self.assertEqual(client.get(f'{URL}/packages/{first["apkSha256"]}.apk').content, self.apk.read_bytes())
            self.assertEqual(client.get(earlier_url).content, self.apk.read_bytes())
            self.assertEqual(client.get(f'{URL}/downloads/fitness-coach-1.2-3-{latest["apkSha256"]}.apk').content,
                             new_apk.read_bytes())
            for wrong_name in ("fitness-coach-1.2-2", "fitness-coach-1.1-3", "fitness-coach-1.1-02"):
                response = client.get(f'{URL}/downloads/{wrong_name}-{first["apkSha256"]}.apk')
                self.assertEqual((response.status_code, response.headers["cache-control"]), (404, "no-store"))
            self.assertEqual(client.get(f'{URL}/bundles/{first["webSha256"]}.zip').status_code, 200)
            for validator in (earlier_headers["etag"], earlier_headers["last-modified"]):
                install = client.get(f"{URL}/install.apk", headers={"Range": "bytes=0-15", "If-Range": validator})
                self.assertEqual((install.status_code, install.content), (200, new_apk.read_bytes()))
                self.assertEqual(install.headers["content-disposition"], 'attachment; filename="fitness-coach-1.2-3.apk"')
            self.assertEqual(client.get(f"{URL}/manifest.json").content, (self.directory / "manifest.json").read_bytes())

    def test_download_names_use_version_code_when_label_is_unsafe_for_the_filename(self):
        label = '1.1 / "内测"'
        apk = self.make_apk("beta.apk", label=label)
        release = publish_release(self.args(apk=apk, native_label=label))
        with self.client() as client:
            for path in ("install.apk", f'downloads/fitness-coach-2-{release["apkSha256"]}.apk'):
                response = client.get(f"{URL}/{path}")
                self.assertEqual((response.status_code, response.content), (200, apk.read_bytes()))
                self.assertEqual(response.headers["content-disposition"], 'attachment; filename="fitness-coach-2.apk"')

    def test_download_page_and_assets_track_the_current_public_apk(self):
        release = publish_release(self.args())
        apk_link = f'<a class="download-button" href="{URL}/install.apk?source=browser" aria-describedby="download-status">'
        script = "/download/assets/download.js"
        resume_page = "/download/assets/apk-download-page.mjs"
        resume_download = "/download/assets/apk-download.mjs"
        ink_art = "/download/assets/training-ink.webp"
        with self.client() as client:
            page = client.get("/download")
            self.assertEqual(page.status_code, 200)
            self.assertEqual(page.headers["content-type"], "text/html; charset=utf-8")
            self.assertEqual(page.headers["cache-control"], "no-store")
            self.assertEqual(page.headers["referrer-policy"], "no-referrer")
            self.assertEqual(page.headers["x-content-type-options"], "nosniff")
            policy = page.headers["content-security-policy"].split("; ")
            self.assertCountEqual(policy, (
                "default-src 'none'", "img-src 'self'", "style-src 'self'", "script-src 'self'",
                "connect-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
            ))
            for label in (
                apk_link, f'src="{ink_art}"', "<title>下载安卓版 · 修身录</title>",
                f'<script src="{script}?v=2" defer></script>',
                f'<script type="module" src="{resume_page}?v=1"></script>',
                f'data-apk-url="{URL}/packages/{release["apkSha256"]}.apk"',
                f'data-apk-digest="{release["apkSha256"]}" data-apk-bytes="{release["apkBytes"]}" hidden',
                'data-apk-save download="fitness-coach-1.1-2.apk" hidden',
                'id="download-status" role="status"', f'data-copy-url="{URL}/install.apk?source=origin" hidden',
                '<meta property="og:title" content="下载修身录安卓版">',
                "版本 1.1", "构建 2", f'{release["apkBytes"] / 1024:.1f} KiB',
            ):
                self.assertIn(label, page.text)
            self.assertEqual(re.findall(r'href="(https://[^"]+)"', page.text), [GITHUB_DOWNLOAD_PAGE, GITHUB_APK])

            for address in (script, resume_page, resume_download):
                self.assertIn(client.get(address).headers["content-type"].split(";")[0],
                              ("text/javascript", "application/javascript"))
            for address, mime in (
                ("/download", "text/html"),
                ("/download/assets/download.css", "text/css"),
                ("/download/assets/app-icon.png", "image/png"),
                (ink_art, "image/webp"),
            ):
                with self.subTest(address=address):
                    full, head = client.get(address), client.head(address)
                    self.assertEqual((full.status_code, head.status_code, head.content), (200, 200, b""))
                    self.assertTrue(full.headers["content-type"].startswith(mime))
                    self.assertEqual(int(head.headers["content-length"]), len(full.content))
            self.assertEqual(client.get("/download/assets/%2e%2e%2findex.html").status_code, 404)

            label = '1.2 <img src=x onerror=a>'
            apk = self.make_apk("new.apk", native=3, label=label, additional={"assets/test.bin": b"a" * 2**20})
            latest = publish_release(self.args(web_version=2, native_max=3, native_version=3, native_label=label, apk=apk))
            page = client.get("/download")
            self.assertEqual(page.status_code, 200)
            self.assertIn(apk_link, page.text)
            self.assertIn("版本 1.2 &lt;img src=x onerror=a&gt;", page.text)
            self.assertIn("构建 3", page.text)
            self.assertIn(f'{latest["apkBytes"] / 2**20:.2f} MiB', page.text)
            self.assertIn(f'data-apk-digest="{latest["apkSha256"]}"', page.text)
            self.assertIn('data-apk-save download="fitness-coach-3.apk" hidden', page.text)
            self.assertNotIn(label, page.text)
            self.assertNotIn("版本 1.1", page.text)
            self.assertEqual(client.get(f"{URL}/install.apk").content, apk.read_bytes())

    def test_download_page_handles_unpublished_or_unavailable_apk(self):
        with self.client() as client:
            def assert_unavailable():
                page, head = client.get("/download"), client.head("/download")
                self.assertEqual((page.status_code, head.status_code, head.content), (503, 503, b""))
                self.assertEqual(page.headers["cache-control"], "no-store")
                self.assertEqual(int(head.headers["content-length"]), len(page.content))
                self.assertIn("Android 安装包暂不可用", page.text)
                self.assertIn(f'href="{GITHUB_DOWNLOAD_PAGE}"', page.text)
                self.assertIn(f'href="{GITHUB_APK}"', page.text)
                self.assertNotIn(f"{URL}/install.apk", page.text)
                self.assertNotIn("/download/assets/download.js", page.text)
                self.assertNotIn(str(self.directory), page.text)

            assert_unavailable()
            release = publish_release(self.args())
            (self.directory / "bundles" / f'{release["webSha256"]}.zip').unlink()
            self.assertEqual(client.get("/download").status_code, 200)

            apk = self.directory / "packages" / f'{release["apkSha256"]}.apk'
            apk.unlink()
            assert_unavailable()
            apk.write_bytes(b"wrong size")
            assert_unavailable()
            apk.write_bytes(self.apk.read_bytes())
            self.assertEqual(client.get("/download").status_code, 200)

            (self.directory / "manifest.json").write_bytes(b"malformed")
            assert_unavailable()

    def test_unpublished_private_malformed_and_missing_files(self):
        with self.client() as client:
            for public in ("manifest.json", "install.apk", f"packages/{'a' * 64}.apk", f"bundles/{'b' * 64}.zip",
                           f"downloads/fitness-coach-1.1-2-{'a' * 64}.apk"):
                self.assertEqual(client.get(f"{URL}/{public}").status_code, 404)

            release = publish_release(self.args())
            secret = self.directory / ".env"
            secret.write_bytes(b"synthetic private data")
            (self.directory / "packages" / f"{'a' * 64}.apk").symlink_to(secret)
            (self.directory / "bundles" / f"{'b' * 64}.zip").mkdir()
            for private in (".env", "packages", "packages/", "bundles", "bundles/%2e%2e%2f.env", "packages/.env.apk",
                            f"packages/{'A' * 64}.apk", f"packages/{'a' * 64}.apk", f"bundles/{'b' * 64}.zip",
                            f'packages/{release["apkSha256"]}.apk/extra', f"downloads/fitness-coach-1.1-2-{'a' * 64}.apk",
                            f'downloads/fitness-coach-1.1-2-{release["apkSha256"].upper()}.apk', "downloads/%2e%2e%2f.env"):
                response = client.get(f"{URL}/{private}")
                self.assertEqual(response.status_code, 404, private)
                self.assertNotIn(secret.read_bytes(), response.content)

            bundle = self.directory / "bundles" / f'{release["webSha256"]}.zip'
            bundle.unlink()
            self.assertEqual(client.get(f"{URL}/manifest.json").status_code, 503)
            self.assertEqual(client.get(f"{URL}/install.apk").status_code, 200)
            publish_release(self.args())
            self.assertEqual(client.get(f"{URL}/manifest.json").status_code, 200)

            file = self.directory / "manifest.json"
            file.write_bytes(json_bytes({"payload": base64.b64encode(b"9" * 5000).decode(), "signature": "YQ=="}))
            for name in ("manifest.json", "install.apk"):
                unavailable = client.get(f"{URL}/{name}")
                self.assertEqual((unavailable.status_code, unavailable.json()["retryable"]), (503, True))
                self.assertEqual(unavailable.headers["cache-control"], "no-store")
            file.unlink()
            file.symlink_to(secret)
            self.assertEqual(client.get(f"{URL}/manifest.json").status_code, 503)

    def test_release_validation_rejects_wrong_metadata_and_private_assets(self):
        wrong_app = self.make_apk("app.apk", package="example.other.android")
        wrong_key = self.make_apk("key.apk", key=self.other_key, key_entry="res/ZP.der")
        ambiguous_key = self.make_apk("ambiguous.apk", key_entry="res/ZP.der",
                                      additional={"res/AB.der": public_der(self.other_key)})
        extra_web_file = self.make_apk("extra.apk", additional={"assets/public/config.json": b"private"})
        other_public = self.root / "other.der"
        other_public.write_bytes(public_der(self.other_key))
        for overrides, message in (
            ({"native_version": 3, "native_max": 3}, "versionCode"),
            ({"native_label": "1.2"}, "versionName"),
            ({"apk": wrong_app}, "application ID"),
            ({"apk": wrong_key}, "APK update public key"),
            ({"apk": ambiguous_key}, "one shortened APK update public key resource"),
            ({"public_key": other_public}, "private key does not match"),
            ({"apk": extra_web_file}, "unexpected or changed web asset"),
        ):
            with self.subTest(overrides=overrides), self.assertRaisesRegex(InvalidRelease, message):
                publish_release(self.args(**overrides))
        for name in (".env", "assets/index.js.map", "fonts/personal.txt"):
            entry = self.dist / name
            entry.write_bytes(b"synthetic private data")
            with self.assertRaises(InvalidRelease):
                publish_release(self.args())
            entry.unlink()
        symbolic = self.dist / "assets/hidden.js"
        symbolic.symlink_to(self.private)
        with self.assertRaisesRegex(InvalidRelease, "Unexpected web build entry"):
            publish_release(self.args())
        symbolic.unlink()
        (self.dist / "assets/index.js").unlink()
        with self.assertRaisesRegex(InvalidRelease, "referenced by index.html"):
            publish_release(self.args())
        self.assertFalse((self.directory / "manifest.json").exists())

    def test_versions_and_failed_manifest_switch_can_be_retried(self):
        first = publish_release(self.args())
        manifest = self.directory / "manifest.json"
        signed_first = manifest.read_bytes()
        (self.dist / "assets/index.js").write_text("console.log('web 2');", encoding="utf-8")
        rebuilt_apk = self.make_apk("rebuilt.apk")
        with self.assertRaisesRegex(InvalidRelease, "higher webVersion"):
            publish_release(self.args())
        with self.assertRaisesRegex(InvalidRelease, "higher nativeVersion"):
            publish_release(self.args(apk=rebuilt_apk, web_version=2))
        self.assertEqual(manifest.read_bytes(), signed_first)

        with patch("fitness_server.updates.publish.os.replace", side_effect=OSError("interrupted")):
            with self.assertRaisesRegex(OSError, "interrupted"):
                publish_release(self.args(web_version=2))
        self.assertEqual(manifest.read_bytes(), signed_first)
        self.assertEqual(len(list((self.directory / "bundles").glob("*.zip"))), 2)
        upgraded = publish_release(self.args(web_version=2))
        self.assertNotEqual(upgraded["webSha256"], first["webSha256"])
        self.assertFalse(list(self.directory.glob(".staging-*")))
        with self.assertRaisesRegex(InvalidRelease, "cannot go backwards"):
            publish_release(self.args())

        archive = self.directory / "packages" / f'{upgraded["apkSha256"]}.apk'
        archive.write_bytes(b"x" * upgraded["apkBytes"])
        with self.assertRaisesRegex(InvalidRelease, "artifact is corrupt"):
            publish_release(self.args(web_version=2))

    def test_published_mirrors_keep_the_signed_manifest_and_origin_downloads_compatible(self):
        release = publish_release(self.args())
        signed = (self.directory / "manifest.json").read_bytes()
        apk, web = release["apkSha256"], release["webSha256"]
        apk_content = self.apk.read_bytes()
        zip_content = (self.directory / "bundles" / f"{web}.zip").read_bytes()
        redirect = "https://cdn.example/stable.apk?signature=temporary&expires=123"
        probed = set()

        def transport(request):
            url = str(request.url)
            self.assertEqual(request.headers["accept-encoding"], "identity")
            self.assertNotIn("cookie", request.headers)
            if url == APK_MIRROR:
                return httpx.Response(302, headers={"Location": redirect, "Set-Cookie": "asset=token; Domain=.example"})
            self.assertIn(url, (redirect, WEB_MIRROR))
            requested = request.headers.get("range")
            if requested:
                self.assertRegex(requested, r"^bytes=[1-9][0-9]*-[0-9]+$")
                probed.add(url)
            return mirror_download(request, apk_content if url == redirect else zip_content)

        with self.client() as client:
            absent = client.get(f"{URL}/mirrors/{apk}")
            self.assertEqual((absent.status_code, absent.content, absent.headers["cache-control"]), (204, b"", "no-store"))
            self.assertEqual(client.get(f"{URL}/mirrors/{apk.upper()}").status_code, 404)
            self.assertNotIn("备用下载（原站）", client.get("/download").text)
            with mirror_transport(transport):
                self.assertEqual(configure_mirrors(self.directory, apk_url=APK_MIRROR, web_url=WEB_MIRROR),
                                 {apk: APK_MIRROR, web: WEB_MIRROR})
            self.assertEqual(probed, {redirect, WEB_MIRROR})
            self.assertEqual(stat.S_IMODE((self.directory / "mirrors.json").stat().st_mode), 0o600)
            self.assertEqual(client.get(f"{URL}/manifest.json").content, signed)
            for digest, url in ((apk, APK_MIRROR), (web, WEB_MIRROR)):
                found = client.get(f"{URL}/mirrors/{digest}")
                self.assertEqual((found.status_code, found.json(), found.headers["cache-control"]),
                                 (200, {"url": url}, "no-store"))
            for method in (client.get, client.head):
                for query in ("", "?source=browser"):
                    with self.subTest(method=method.__name__, query=query):
                        download = method(f"{URL}/install.apk{query}", follow_redirects=False)
                        self.assertEqual((download.status_code, download.headers["location"], download.content),
                                         (307, APK_MIRROR, b""))
                        self.assertEqual(download.headers["cache-control"], "no-store")
                origin = method(f"{URL}/install.apk?source=origin")
                self.assertEqual(origin.status_code, 200)
                self.assertEqual(origin.headers["content-disposition"], 'attachment; filename="fitness-coach-1.1-2.apk"')
                self.assertEqual(int(origin.headers["content-length"]), len(apk_content))
            for path, content in (
                ("install.apk?source=origin", apk_content),
                (f"downloads/fitness-coach-1.1-2-{apk}.apk", apk_content),
                (f"packages/{apk}.apk", apk_content),
                (f"bundles/{web}.zip", zip_content),
            ):
                with self.subTest(path=path):
                    origin = client.get(f"{URL}/{path}", headers={"Range": "bytes=5-15"})
                    self.assertEqual((origin.status_code, origin.content), (206, content[5:16]))
                    self.assertEqual(origin.headers["content-range"], f"bytes 5-15/{len(content)}")
            page = client.get("/download")
            self.assertIn(
                f'<a class="download-backup" href="{URL}/install.apk?source=origin" '
                'aria-describedby="download-status">备用下载（原站）</a>',
                page.text,
            )
            self.assertIn("若浏览器提示下载失败，可返回本页", page.text)
            self.assertNotIn(APK_MIRROR, page.text)
            self.assertEqual(int(client.head("/download").headers["content-length"]), len(page.content))

            subprocess.run([sys.executable, "-m", "fitness_server.updates.mirrors", "--release-dir", str(self.directory),
                            "--disable"], check=True, capture_output=True, cwd=PUBLISH_SCRIPT.parents[1])
            self.assertEqual(client.get(f"{URL}/mirrors/{apk}").status_code, 204)
            self.assertEqual(client.get(f"{URL}/mirrors/{web}").status_code, 204)
            self.assertEqual(client.get(f"{URL}/install.apk").content, apk_content)
            self.assertNotIn("备用下载（原站）", client.get("/download").text)

    def test_failed_mirror_checks_keep_the_previous_map(self):
        release = publish_release(self.args())
        apk_content = self.apk.read_bytes()
        zip_content = (self.directory / "bundles" / f'{release["webSha256"]}.zip').read_bytes()
        with mirror_transport(lambda request: mirror_download(request, apk_content)):
            configure_mirrors(self.directory, apk_url=APK_MIRROR)
        mirror_map = self.directory / "mirrors.json"
        before = mirror_map.read_bytes()

        for url in ("http://files.example/file.zip", "https://user:pass@files.example/file.zip",
                    "https://files.example/file.zip?X-Amz-Signature=temporary"):
            with self.subTest(url=url), self.assertRaises(InvalidRelease):
                configure_mirrors(self.directory, web_url=url)

        for fault, message in (
            ("digest", "SHA-256"), ("size", "Content-Length"), ("encoded", "encoded representation"),
            ("range_status", "HTTP 206"), ("range_header", "Content-Range"), ("range_bytes", "range bytes"),
            ("http_redirect", "redirect must point to HTTPS"), ("credential_redirect", "redirect must point to HTTPS"),
            ("ambiguous_redirect", "redirect must point to HTTPS"),
        ):
            def transport(request):
                if request.url.host == "code.example":
                    return mirror_download(request, apk_content)
                redirects = {
                    "http_redirect": "http://files.example/file.zip",
                    "credential_redirect": "https://user@cdn.example/file.zip",
                    "ambiguous_redirect": "///cdn.example/file.zip",
                }
                if fault in redirects:
                    return httpx.Response(302, headers={"Location": redirects[fault]})
                if fault == "digest":
                    return mirror_download(request, b"0" + zip_content[1:])
                if fault == "size":
                    return mirror_download(request, zip_content[:-1])
                if fault == "range_status" and "range" in request.headers:
                    return httpx.Response(200, stream=httpx.ByteStream(zip_content))
                content = zip_content
                if fault == "range_bytes" and "range" in request.headers:
                    content = b"0" * len(zip_content)
                response = mirror_download(request, content)
                if fault == "range_header" and "range" in request.headers:
                    response.headers["content-range"] = f"bytes 0-100/{len(zip_content)}"
                if fault == "encoded":
                    response.headers["content-encoding"] = "gzip"
                return response

            with self.subTest(fault=fault), mirror_transport(transport), self.assertRaisesRegex(InvalidRelease, message):
                configure_mirrors(self.directory, apk_url=APK_MIRROR.replace("/v1/", "/v2/"), web_url=WEB_MIRROR)
            self.assertEqual(mirror_map.read_bytes(), before)

        async def delayed(request):
            await asyncio.sleep(1)
            return mirror_download(request, zip_content)

        with (mirror_transport(delayed), patch("fitness_server.updates.mirrors.VERIFY_TIMEOUT", 0.02),
              self.assertRaisesRegex(InvalidRelease, "timed out")):
            configure_mirrors(self.directory, web_url=WEB_MIRROR)
        self.assertEqual(mirror_map.read_bytes(), before)

        with (mirror_transport(lambda request: mirror_download(request, zip_content)),
              patch("fitness_server.updates.mirror_store.os.replace", side_effect=OSError("interrupted")),
              self.assertRaisesRegex(OSError, "interrupted")):
            configure_mirrors(self.directory, web_url=WEB_MIRROR)
        self.assertEqual(mirror_map.read_bytes(), before)
        self.assertFalse(list(self.directory.glob(".mirrors-*")))

    def test_mirror_publish_detects_a_new_release_and_preserves_previous_digest(self):
        first = publish_release(self.args())
        old_web = first["webSha256"]
        original_zip = (self.directory / "bundles" / f"{old_web}.zip").read_bytes()
        with mirror_transport(lambda request: mirror_download(request, original_zip)):
            configure_mirrors(self.directory, web_url=WEB_MIRROR)
        new_apk = self.make_apk("next.apk", native=3, label="1.2")

        def transport(request):
            if "range" in request.headers:
                publish_release(self.args(web_version=2, native_max=3, native_version=3, native_label="1.2", apk=new_apk))
            return mirror_download(request, original_zip)

        with mirror_transport(transport), self.assertRaisesRegex(InvalidRelease, "changed during verification"):
            configure_mirrors(self.directory, web_url=WEB_MIRROR.replace("/v1/", "/v2/"))
        with self.client() as client:
            self.assertEqual(client.get(f"{URL}/mirrors/{old_web}").json(), {"url": WEB_MIRROR})
            self.assertEqual(client.get(f"{URL}/install.apk").content, new_apk.read_bytes())
            self.assertNotIn("备用下载（原站）", client.get("/download").text)

    def test_mirror_publish_respects_a_concurrent_disable(self):
        publish_release(self.args())
        configure_mirrors(self.directory, disable=True)
        content = self.apk.read_bytes()

        def transport(request):
            if "range" in request.headers:
                configure_mirrors(self.directory, disable=True)
            return mirror_download(request, content)

        with mirror_transport(transport), self.assertRaisesRegex(InvalidRelease, "changed during verification"):
            configure_mirrors(self.directory, apk_url=APK_MIRROR)
        self.assertEqual((self.directory / "mirrors.json").read_bytes(), b"{}")

    def test_bad_mirror_storage_falls_back_to_origin(self):
        release = publish_release(self.args())
        apk = release["apkSha256"]
        mirror_map = self.directory / "mirrors.json"
        mirror_map.write_bytes(json_bytes({apk: "http://files.example/unsafe.apk"}))
        with self.client() as client:
            self.assertEqual(client.get(f"{URL}/mirrors/{apk}").status_code, 204)
            self.assertEqual(client.get(f"{URL}/install.apk").content, self.apk.read_bytes())
            self.assertNotIn("备用下载（原站）", client.get("/download").text)
            mirror_map.unlink()
            mirror_map.symlink_to(self.private)
            self.assertEqual(client.get(f"{URL}/mirrors/{apk}").status_code, 204)
            self.assertEqual(client.get(f"{URL}/install.apk").content, self.apk.read_bytes())
        configure_mirrors(self.directory, disable=True)
        self.assertFalse(mirror_map.is_symlink())
        self.assertEqual(mirror_map.read_bytes(), b"{}")

    def test_settings_have_private_default_and_allow_override(self):
        configuration = {"FITNESS_MODE": "test", "FITNESS_DB_PATH": str(self.root / "isolated.sqlite3"),
                         "FITNESS_ANDROID_RELEASE_DIR": str(self.directory)}
        with patch.dict(os.environ, configuration, clear=True):
            self.assertEqual(Settings.from_environment().android_release_dir, self.directory)
            with patch.dict(os.environ, {"FITNESS_ANDROID_RELEASE_DIR": ""}):
                self.assertEqual(Settings.from_environment().android_release_dir,
                                 Path.home() / ".local/share/fitness-coach/android-releases")
