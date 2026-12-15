import asyncio
import base64
import json
import os
import threading
import unittest
from contextlib import ExitStack
from datetime import datetime, timezone
from email.message import Message
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from time import time
from unittest.mock import patch
from urllib.parse import urlencode
from urllib.request import BaseHandler, ProxyHandler
from urllib.response import addinfourl

import httpx
from fastapi.testclient import TestClient

from fitness_server.app import create_app
from fitness_server.settings import Settings
from fitness_server.updates.github_redirects import GithubReleaseRedirects
from fitness_server.updates.mirror_store import available_mirrors, write_mirrors
from fitness_server.updates.release import json_bytes


UPDATES = "/api/v1/updates/android"
MANIFEST = f"{UPDATES}/manifest.json"
BROWSER_INSTALL = f"{UPDATES}/install.apk?source=browser"
HINTS = {"X-Fitness-Mirror-Hints": "1"}
GITHUB = "https://github.com/team/fitness/releases/download/v1/package.apk"
GITHUB_WEB = "https://github.com/team/fitness/releases/download/v1/bundle.zip"
CDN = "https://release-assets.githubusercontent.com/asset"
OTHER_MIRROR = "https://downloads.example.net/releases/package.apk"


def utc_date(timestamp):
    return datetime.fromtimestamp(timestamp, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def signed_cdn(now=None, **overrides):
    now = int(time()) if now is None else now
    claims = json_bytes({"exp": overrides.pop("jwt_expiry", now + 300)})
    payload = base64.urlsafe_b64encode(claims).decode().rstrip("=")
    query = {"se": utc_date(now + 3_600), "ske": utc_date(now + 3_600),
             "sig": "fixture-signature", "jwt": f"fixture.{payload}.fixture", **overrides}
    return f"{CDN}?{urlencode(query)}"


class HeadTransport(BaseHandler):
    handler_order = 450

    def __init__(self, head):
        self.head = head
        self.calls = []

    def https_open(self, request):
        self.calls.append((request.get_method(), request.full_url))
        status, locations = self.head(request.full_url)
        headers = Message()
        for location in locations:
            headers["Location"] = location
        return addinfourl(BytesIO(), headers, request.full_url, status)


def use_transport(resolver, head):
    transport = HeadTransport(head)
    resolver._opener.add_handler(transport)
    return transport


def write_release(releases, package, bundle, *, web_version=21):
    apk_digest, web_digest = sha256(package).hexdigest(), sha256(bundle).hexdigest()
    release = {
        "schema": 1, "channel": "android-daily", "webVersion": web_version, "nativeVersion": 9,
        "nativeMin": 9, "nativeMax": 9, "nativeLabel": "1.8", "apkSha256": apk_digest,
        "webSha256": web_digest, "apkBytes": len(package), "webBytes": len(bundle),
    }
    envelope = json_bytes({"payload": base64.b64encode(json_bytes(release)).decode(), "signature": "c2ln"})
    for collection, digest, suffix, content in (
        ("packages", apk_digest, "apk", package), ("bundles", web_digest, "zip", bundle),
    ):
        (releases / collection).mkdir(parents=True, exist_ok=True)
        (releases / collection / f"{digest}.{suffix}").write_bytes(content)
    pending = releases / ".manifest-pending"
    pending.write_bytes(envelope)
    pending.replace(releases / "manifest.json")
    return apk_digest, web_digest, envelope


class GithubReleaseRedirectsTest(unittest.IsolatedAsyncioTestCase):
    def create_resolver(self, head):
        resolver = GithubReleaseRedirects()
        self.addCleanup(resolver.close)
        return resolver, use_transport(resolver, head)

    async def test_forwards_only_a_fresh_asset_and_caches_the_result(self):
        cdn = signed_cdn()
        resolver, transport = self.create_resolver(lambda _: (302, [cdn]))
        self.assertEqual(await resolver.lookup(GITHUB), cdn)
        self.assertEqual(await resolver.lookup(GITHUB), cdn)
        self.assertEqual(transport.calls, [("HEAD", GITHUB)])

    async def test_skips_non_release_and_non_github_urls(self):
        resolver, transport = self.create_resolver(lambda _: self.fail("unexpected network request"))
        for source in (OTHER_MIRROR, GITHUB.replace("github.com", "github.com.example.org"),
                       GITHUB.replace("github.com", "other@github.com"),
                       GITHUB.replace("/releases/download/v1/", "/raw/v1/"), GITHUB + "?query=yes"):
            self.assertEqual(await resolver.lookup(source), source)
        self.assertFalse(transport.calls)

    async def test_ignores_unexpected_or_stale_redirects(self):
        now = int(time())
        valid = signed_cdn(now)
        responses = [
            (200, [valid]), (301, [valid]), (302, []), (302, [valid, valid]),
            (302, [valid.replace("https:", "http:")]),
            (302, [valid.replace("githubusercontent.com", "githubusercontent.com.example.org")]),
            (302, [valid.replace("release-assets", "user@release-assets")]),
            (302, [valid.replace(".com/", ".com:443/")]),
            (302, [valid.removeprefix("https:")]),
            (302, [valid + "&se=" + utc_date(now + 7_200)]),
            (302, [signed_cdn(now, se=utc_date(now - 5))]),
            (302, [signed_cdn(now, ske=utc_date(now + 5))]),
            (302, [signed_cdn(now, jwt_expiry=now + 30)]),
            (302, [signed_cdn(now, jwt="malformed.jwt")]),
        ]
        resolver, transport = self.create_resolver(lambda _: responses[len(transport.calls) - 1])
        for index, response in enumerate(responses):
            with self.subTest(index=index, status=response[0]):
                source = GITHUB.replace("/v1/", f"/v{index + 1}/")
                self.assertEqual(await resolver.lookup(source), source)
        self.assertEqual(len(transport.calls), len(responses))

    async def test_rechecks_expiry_during_the_cache_window(self):
        now = int(time())
        cdn = signed_cdn(now, jwt_expiry=now + 100)
        resolver, transport = self.create_resolver(lambda _: (302, [cdn]))
        with patch("fitness_server.updates.github_redirects.time", return_value=now) as clock:
            self.assertEqual(await resolver.lookup(GITHUB), cdn)
            clock.return_value = now + 42
            self.assertEqual(await resolver.lookup(GITHUB), GITHUB)
        self.assertEqual(transport.calls, [("HEAD", GITHUB), ("HEAD", GITHUB)])

    async def test_network_errors_are_briefly_cached(self):
        def fail(_):
            raise TimeoutError

        resolver, transport = self.create_resolver(fail)
        with patch("fitness_server.updates.github_redirects.RETRY_SECONDS", 0.04):
            self.assertEqual(await resolver.lookup(GITHUB), GITHUB)
            self.assertEqual(await resolver.lookup(GITHUB), GITHUB)
            self.assertEqual(len(transport.calls), 1)
            await asyncio.sleep(0.08)
            self.assertEqual(await resolver.lookup(GITHUB), GITHUB)
        self.assertEqual(len(transport.calls), 2)

    async def test_overlapping_lookups_share_one_request(self):
        cdn = signed_cdn()
        started, release = threading.Event(), threading.Event()

        def head(_):
            started.set()
            release.wait(2)
            return 302, [cdn]

        resolver, transport = self.create_resolver(head)
        lookups = asyncio.gather(*(resolver.lookup(GITHUB) for _ in range(12)))
        try:
            self.assertTrue(await asyncio.to_thread(started.wait, 0.5))
        finally:
            release.set()
        self.assertEqual(await lookups, [cdn] * 12)
        self.assertEqual(transport.calls, [("HEAD", GITHUB)])

    async def test_slow_probes_do_not_block_or_queue_more_queries(self):
        release = threading.Event()

        def head(_):
            release.wait(2)
            return 503, []

        resolver, transport = self.create_resolver(head)
        urls = [GITHUB.replace("/v1/", f"/v{version}/") for version in range(1, 6)]
        loop = asyncio.get_running_loop()
        try:
            with patch("fitness_server.updates.github_redirects.LOOKUP_TIMEOUT", 0.05):
                before = loop.time()
                self.assertEqual(await asyncio.gather(*(resolver.lookup(url) for url in urls)), urls)
                self.assertEqual(await resolver.lookup(urls[0]), urls[0])
                self.assertLess(loop.time() - before, 0.5)
                self.assertCountEqual(transport.calls, [("HEAD", url) for url in urls[:2]])
        finally:
            release.set()

    async def test_reads_explicit_or_environment_proxy_without_key_log(self):
        with TemporaryDirectory() as directory:
            key_log = Path(directory) / "tls.log"
            env = {"HTTPS_PROXY": "http://proxy.example.org:8080", "SSLKEYLOGFILE": str(key_log)}
            with patch.dict(os.environ, env, clear=True):
                default = GithubReleaseRedirects()
                self.addCleanup(default.close)
                override_url = "http://proxy-user:fixture-secret@mirror-proxy.example.org:8080"
                with patch.dict(os.environ, {"FITNESS_ANDROID_MIRROR_PROXY": override_url}):
                    settings = Settings.from_environment()
                    explicit = GithubReleaseRedirects(settings.android_mirror_proxy)
                    self.addCleanup(explicit.close)
                    self.assertNotIn("fixture-secret", repr(settings))
                self.assertEqual(os.environ["HTTPS_PROXY"], env["HTTPS_PROXY"])
            for resolver, expected in ((default, env["HTTPS_PROXY"]), (explicit, override_url)):
                handler = next(h for h in resolver._opener.handlers if isinstance(h, ProxyHandler))
                self.assertEqual(handler.proxies["https"], expected)
            self.assertFalse(key_log.exists())


class AndroidMirrorApiTest(unittest.TestCase):
    def test_github_lookup_returns_a_range_capable_url_and_preserves_origins(self):
        package, bundle = b"released APK bytes", b"released ZIP bytes"
        signed_url = signed_cdn()

        def cdn(request):
            self.assertEqual(str(request.url), signed_url)
            self.assertEqual(request.headers["range"], "bytes=4-8")
            return httpx.Response(206, content=package[4:9], headers={"Content-Range": f"bytes 4-8/{len(package)}"})

        with TemporaryDirectory() as directory:
            folder = Path(directory)
            releases = folder / "releases"
            apk_digest, web_digest, envelope = write_release(releases, package, bundle)
            mirrors = {apk_digest: GITHUB, web_digest: OTHER_MIRROR}
            write_mirrors(releases, mirrors)
            settings = Settings("test", folder / "db.sqlite3", android_release_dir=releases)
            app = create_app(settings)
            with TestClient(app, client=("127.0.0.1", 5000)) as client:
                transport = use_transport(app.state.android_mirror_redirects, lambda _: (302, [signed_url]))
                found = client.get(f"{UPDATES}/mirrors/{apk_digest}")
                self.assertEqual((found.status_code, found.json()), (200, {"url": signed_url}))
                self.assertEqual(found.headers["cache-control"], "no-store")
                with httpx.Client(transport=httpx.MockTransport(cdn)) as mirror:
                    response = mirror.get(found.json()["url"], headers={"Range": "bytes=4-8"})
                    self.assertEqual((response.status_code, response.content), (206, package[4:9]))

                other = client.get(f"{UPDATES}/mirrors/{web_digest}")
                self.assertEqual(other.json(), {"url": OTHER_MIRROR})
                self.assertEqual(client.get(f"{UPDATES}/mirrors/{'a' * 64}").status_code, 204)
                self.assertEqual(client.get(f"{UPDATES}/mirrors/{apk_digest.upper()}").status_code, 404)
                self.assertEqual(client.get(f"{UPDATES}/manifest.json").content, envelope)
                install = client.get(f"{UPDATES}/install.apk", follow_redirects=False)
                self.assertEqual((install.status_code, install.headers["location"]), (307, GITHUB))
                for path in (f"{UPDATES}/packages/{apk_digest}.apk", f"{UPDATES}/install.apk?source=origin"):
                    with self.subTest(path=path):
                        origin = client.get(path, headers={"Range": "bytes=4-8"})
                        self.assertEqual((origin.status_code, origin.content), (206, package[4:9]))

                self.assertEqual(transport.calls, [("HEAD", GITHUB)])
                self.assertEqual(json.loads((releases / "mirrors.json").read_bytes()), mirrors)
                write_mirrors(releases, {web_digest: OTHER_MIRROR})
                self.assertEqual(client.get(f"{UPDATES}/mirrors/{apk_digest}").status_code, 204)

            with TestClient(app, client=("127.0.0.1", 5000)) as client:
                write_mirrors(releases, mirrors)
                transport = use_transport(app.state.android_mirror_redirects, lambda _: (503, []))
                self.assertEqual(client.get(f"{UPDATES}/mirrors/{apk_digest}").json(), {"url": GITHUB})
                self.assertEqual(transport.calls, [("HEAD", GITHUB)])


class AndroidBrowserInstallTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        folder = Path(directory.name)
        self.releases = folder / "releases"
        self.package = b"released APK bytes"
        self.apk, self.web, _ = write_release(self.releases, self.package, b"released ZIP bytes")
        write_mirrors(self.releases, {self.apk: GITHUB, self.web: GITHUB_WEB})
        app = create_app(Settings("test", folder / "db.sqlite3", android_release_dir=self.releases))
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.client = stack.enter_context(TestClient(app, client=("127.0.0.1", 5000)))
        self.resolver = app.state.android_mirror_redirects

    def test_download_page_links_work_without_scripts_and_resolve_only_on_request(self):
        cdn = signed_cdn()
        transport = use_transport(self.resolver, lambda _: (302, [cdn]))
        page = self.client.get("/download")
        origin_url = f"{UPDATES}/install.apk?source=origin"
        self.assertIn(f'<a class="download-button" href="{BROWSER_INSTALL}"', page.text)
        self.assertIn(f'<a class="download-backup" href="{origin_url}"', page.text)
        self.assertNotIn(CDN, page.text)

        legacy = self.client.get(f"{UPDATES}/install.apk", follow_redirects=False)
        self.assertEqual((legacy.status_code, legacy.headers["location"]), (307, GITHUB))
        origin = self.client.get(origin_url, follow_redirects=False)
        self.assertEqual((origin.status_code, origin.content), (200, self.package))
        self.assertFalse(transport.calls)

        for method in (self.client.get, self.client.head):
            with self.subTest(method=method.__name__):
                response = method(BROWSER_INSTALL, follow_redirects=False)
                self.assertEqual((response.status_code, response.content), (307, b""))
                self.assertEqual(response.headers["location"], cdn)
                self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(transport.calls, [("HEAD", GITHUB)])
        self.assertNotIn(CDN, self.client.get("/download").text)

    def test_browser_uses_origin_when_cached_url_expires_or_redirect_host_is_invalid(self):
        now = int(time())
        cdn = signed_cdn(now, jwt_expiry=now + 100)
        transport = use_transport(self.resolver, lambda _: (302, [cdn]))
        with patch("fitness_server.updates.github_redirects.time", return_value=now) as clock:
            self.assertEqual(self.client.get(BROWSER_INSTALL, follow_redirects=False).headers["location"], cdn)
            clock.return_value = now + 42
            response = self.client.get(BROWSER_INSTALL, follow_redirects=False)
        self.assertEqual((response.status_code, response.content), (200, self.package))
        self.assertNotIn("location", response.headers)

        alternate = GITHUB.replace("/v1/", "/v2/")
        write_mirrors(self.releases, {self.apk: alternate})
        transport.head = lambda _: (302, [cdn.replace("githubusercontent.com", "example.org")])
        response = self.client.get(BROWSER_INSTALL, follow_redirects=False)
        self.assertEqual((response.status_code, response.content), (200, self.package))
        self.assertNotIn("location", response.headers)
        self.assertEqual(transport.calls, [("HEAD", GITHUB), ("HEAD", GITHUB), ("HEAD", alternate)])

    def test_browser_uses_origin_when_github_does_not_have_a_canonical_release_url(self):
        mirror = GITHUB.replace("github.com", "GitHub.com:443")
        write_mirrors(self.releases, {self.apk: mirror})
        transport = use_transport(self.resolver, lambda _: self.fail("unexpected network request"))
        response = self.client.get(BROWSER_INSTALL, follow_redirects=False)
        self.assertEqual((response.status_code, response.content), (200, self.package))
        self.assertNotIn("location", response.headers)
        self.assertFalse(transport.calls)

    def test_browser_uses_origin_if_github_does_not_answer_before_the_deadline(self):
        finish = threading.Event()

        def head(_):
            finish.wait(2)
            return 302, [signed_cdn()]

        transport = use_transport(self.resolver, head)
        try:
            with patch("fitness_server.updates.github_redirects.LOOKUP_TIMEOUT", 0.05):
                response = self.client.get(BROWSER_INSTALL, follow_redirects=False)
            self.assertEqual((response.status_code, response.content), (200, self.package))
            self.assertNotIn("location", response.headers)
            self.assertEqual(transport.calls, [("HEAD", GITHUB)])
        finally:
            finish.set()

    def test_browser_fallback_targets_the_apk_selected_before_the_probe(self):
        new_package = b"new APK content"

        def publish_then_fail(_):
            write_release(self.releases, new_package, b"new ZIP bytes", web_version=22)
            return 503, []

        transport = use_transport(self.resolver, publish_then_fail)
        headers = {"Range": "bytes=4-8", "If-Range": f'"{self.apk}"'}
        response = self.client.get(BROWSER_INSTALL, headers=headers, follow_redirects=False)
        self.assertEqual((response.status_code, response.content), (206, self.package[4:9]))
        self.assertEqual(response.headers["content-range"], f"bytes 4-8/{len(self.package)}")
        self.assertEqual(response.headers["content-type"], "application/vnd.android.package-archive")
        self.assertEqual(response.headers["content-disposition"], 'attachment; filename="fitness-coach-1.8-9.apk"')
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(response.headers["etag"], headers["If-Range"])
        self.assertNotIn("location", response.headers)

        response = self.client.get(BROWSER_INSTALL, headers=headers, follow_redirects=False)
        self.assertEqual((response.status_code, response.content), (200, new_package))
        self.assertEqual(response.headers["etag"], f'"{sha256(new_package).hexdigest()}"')
        self.assertEqual(transport.calls, [("HEAD", GITHUB)])


class AndroidManifestMirrorHintsTest(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        folder = Path(directory.name)
        self.releases = folder / "releases"
        self.package = b"released APK bytes"
        self.apk, self.web, self.envelope = write_release(self.releases, self.package, b"released ZIP bytes")
        self.app = create_app(Settings("test", folder / "db.sqlite3", android_release_dir=self.releases))
        stack = ExitStack()
        self.addCleanup(stack.close)
        self.client = stack.enter_context(TestClient(self.app, client=("127.0.0.1", 5000)))
        self.resolver = self.app.state.android_mirror_redirects

    def assert_manifest(self, response, hints):
        self.assertEqual((response.status_code, response.content), (200, self.envelope))
        self.assertEqual(response.headers["content-type"], "application/json")
        self.assertEqual(response.headers["content-length"], str(len(self.envelope)))
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual({name: value for name, value in response.headers.items() if name.startswith("x-fitness-")},
                         {name.lower(): value for name, value in hints.items()})

    def test_resolves_both_current_mirrors_in_parallel_with_the_existing_cache(self):
        old_digest = "a" * 64
        write_mirrors(self.releases, {old_digest: GITHUB.replace("/v1/", "/old/"),
                                      self.apk: GITHUB, self.web: GITHUB_WEB})
        links = {GITHUB: signed_cdn(), GITHUB_WEB: signed_cdn(sig="fixture-web-signature")}
        probing = threading.Barrier(2, timeout=1)

        def head(url):
            probing.wait()
            return 302, [links[url]]

        transport = use_transport(self.resolver, head)
        self.assert_manifest(self.client.get(MANIFEST, headers=HINTS), {
            **HINTS, "X-Fitness-Apk-Mirror": GITHUB, "X-Fitness-Web-Mirror": GITHUB_WEB,
            "X-Fitness-Apk-CDN": links[GITHUB], "X-Fitness-Web-CDN": links[GITHUB_WEB],
        })
        for digest, permanent in ((self.apk, GITHUB), (self.web, GITHUB_WEB)):
            self.assertEqual(self.client.get(f"{UPDATES}/mirrors/{digest}").json(), {"url": links[permanent]})
        self.assertCountEqual(transport.calls, [("HEAD", GITHUB), ("HEAD", GITHUB_WEB)])

    def test_legacy_get_and_all_head_requests_skip_mirror_storage(self):
        write_mirrors(self.releases, {self.apk: GITHUB, self.web: GITHUB_WEB})
        with patch("fitness_server.updates.routes.available_mirrors") as read_mirrors:
            self.assert_manifest(self.client.get(MANIFEST), {})
            self.assert_manifest(self.client.get(MANIFEST, headers={"X-Fitness-Mirror-Hints": "0"}), {})
            head = self.client.head(MANIFEST, headers=HINTS)
            self.assertEqual((head.status_code, head.content), (200, b""))
            self.assertEqual(dict(head.headers), dict(self.client.get(MANIFEST).headers))
            read_mirrors.assert_not_called()

    def test_missing_disabled_and_corrupt_maps_return_only_the_capability_flag(self):
        with patch.object(self.resolver, "lookup", wraps=self.resolver.lookup) as lookup:
            self.assert_manifest(self.client.get(MANIFEST, headers=HINTS), HINTS)
            for mirrors in ({}, {"a" * 64: GITHUB}, {self.apk: f"{GITHUB}?invalid=query"}):
                with self.subTest(mirrors=mirrors):
                    write_mirrors(self.releases, mirrors)
                    self.assert_manifest(self.client.get(MANIFEST, headers=HINTS), HINTS)
            (self.releases / "mirrors.json").write_bytes(b"{invalid")
            self.assert_manifest(self.client.get(MANIFEST, headers=HINTS), HINTS)
            lookup.assert_not_called()

    def test_timed_out_probe_and_non_github_mirror_keep_permanent_urls(self):
        write_mirrors(self.releases, {self.apk: GITHUB, self.web: OTHER_MIRROR})
        started, finish = threading.Event(), threading.Event()

        def head(_):
            started.set()
            finish.wait(2)
            return 302, [signed_cdn()]

        transport = use_transport(self.resolver, head)
        try:
            with patch("fitness_server.updates.github_redirects.LOOKUP_TIMEOUT", 0.1):
                self.assert_manifest(self.client.get(MANIFEST, headers=HINTS), {
                    **HINTS, "X-Fitness-Apk-Mirror": GITHUB, "X-Fitness-Web-Mirror": OTHER_MIRROR,
                })
            self.assertTrue(started.is_set())
        finally:
            finish.set()
        self.assertEqual(transport.calls, [("HEAD", GITHUB)])

    def test_resolver_error_leaves_the_other_resource_hint_available(self):
        write_mirrors(self.releases, {self.apk: GITHUB, self.web: GITHUB_WEB})
        cdn = signed_cdn()

        async def lookup(url):
            if url == GITHUB:
                raise RuntimeError("optional redirect failed")
            return cdn

        with patch.object(self.resolver, "lookup", side_effect=lookup):
            self.assert_manifest(self.client.get(MANIFEST, headers=HINTS), {
                **HINTS, "X-Fitness-Apk-Mirror": GITHUB, "X-Fitness-Web-Mirror": GITHUB_WEB,
                "X-Fitness-Web-CDN": cdn,
            })

    def test_release_switch_between_reads_uses_the_digests_in_the_response(self):
        def switch_release(directory):
            apk, web, _ = write_release(directory, b"new APK", b"new ZIP", web_version=22)
            write_mirrors(directory, {apk: GITHUB, web: GITHUB_WEB})
            return available_mirrors(directory)

        with (patch("fitness_server.updates.routes.available_mirrors", side_effect=switch_release),
              patch.object(self.resolver, "lookup", wraps=self.resolver.lookup) as lookup):
            self.assert_manifest(self.client.get(MANIFEST, headers=HINTS), HINTS)
            lookup.assert_not_called()
        self.assertNotEqual(self.client.get(MANIFEST).content, self.envelope)
        origin = self.client.get(f"{UPDATES}/packages/{self.apk}.apk", headers={"Range": "bytes=4-8"})
        self.assertEqual((origin.status_code, origin.content), (206, self.package[4:9]))

    def test_unavailable_or_unpublished_manifest_does_not_expose_hints(self):
        write_mirrors(self.releases, {self.apk: GITHUB, self.web: GITHUB_WEB})
        with patch("fitness_server.updates.routes.available_mirrors") as read_mirrors:
            (self.releases / "bundles" / f"{self.web}.zip").unlink()
            self.assertEqual(self.client.get(MANIFEST, headers=HINTS).status_code, 503)
            (self.releases / "manifest.json").unlink()
            self.assertEqual(self.client.get(MANIFEST, headers=HINTS).status_code, 404)
            read_mirrors.assert_not_called()
