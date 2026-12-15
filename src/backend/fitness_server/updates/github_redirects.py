import asyncio
import base64
import json
import re
import ssl
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import datetime
from http.client import HTTPException
from time import time
from urllib.parse import parse_qs, urlsplit
from urllib.request import HTTPSHandler, HTTPErrorProcessor, ProxyHandler, Request, build_opener

from .mirror_store import check_https_url


GITHUB_RELEASE = re.compile(
    r"https://github\.com/[A-Za-z0-9-]+/[A-Za-z0-9_][A-Za-z0-9_.-]*/releases/download/[^/?#]+/[^/?#]+"
)
ASSET_HOST = "release-assets.githubusercontent.com"
LOOKUP_TIMEOUT = 0.8
SOCKET_TIMEOUT = 0.8
MAX_PROBES = 2
MAX_ENTRIES = 64
CACHE_SECONDS = 60
RETRY_SECONDS = 10
EXPIRY_MARGIN = 60


class _ReadResponse(HTTPErrorProcessor):
    def http_response(self, request, response):
        return response

    https_response = http_response


@dataclass(frozen=True)
class _AssetLink:
    url: str = field(repr=False)
    expires_at: float

    def usable_for(self):
        return self.expires_at - time() - EXPIRY_MARGIN


def _signed_time(values):
    value, = values
    if not value.endswith("Z"):
        raise ValueError("Expected a UTC expiry")
    return datetime.fromisoformat(value[:-1] + "+00:00").timestamp()


def _asset_link(location):
    parts = urlsplit(check_https_url(location))
    if parts.netloc != ASSET_HOST or not parts.path.strip("/"):
        return None

    fields = parse_qs(parts.query, keep_blank_values=True, max_num_fields=32)
    signature, = fields["sig"]
    if not signature:
        return None
    expires_at = _signed_time(fields["se"])
    if "ske" in fields:
        expires_at = min(expires_at, _signed_time(fields["ske"]))

    # GitHub's download JWT can expire before the storage URL. Read its expiry only to shorten reuse.
    jwt, = fields["jwt"]
    _, payload, _ = jwt.split(".")
    payload += "=" * (-len(payload) % 4)
    claims = json.loads(base64.b64decode(payload, altchars=b"-_", validate=True))
    jwt_expiry = claims["exp"]
    if type(jwt_expiry) is not int:
        return None
    return _AssetLink(location, min(expires_at, jwt_expiry))


class GithubReleaseRedirects:
    def __init__(self, proxy=None):
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.load_default_certs()
        proxy_handler = ProxyHandler({"https": proxy} if proxy else None)
        self._opener = build_opener(proxy_handler, HTTPSHandler(context=context), _ReadResponse())
        self._workers = ThreadPoolExecutor(max_workers=MAX_PROBES, thread_name_prefix="github-release")
        self._pending = {}
        self._cache = {}

    def close(self):
        for task, _ in self._pending.values():
            task.cancel()
        for _, expiry in self._cache.values():
            expiry.cancel()
        self._cache.clear()
        self._workers.shutdown(wait=False, cancel_futures=True)

    def _probe(self, url):
        request = Request(url, method="HEAD", headers={"Accept-Encoding": "identity", "Cache-Control": "no-cache"})
        try:
            with self._opener.open(request, timeout=SOCKET_TIMEOUT) as response:
                locations = response.headers.get_all("Location", [])
                if response.status == 302 and len(locations) == 1:
                    return _asset_link(locations[0])
        except (OSError, HTTPException, ValueError, KeyError, TypeError, RecursionError, OverflowError):
            # Response headers can contain a bearer URL. Keep failures to the permanent URL.
            return None

    def _evict(self, url):
        _, expiry = self._cache.pop(url)
        expiry.cancel()

    async def _resolve(self, url):
        try:
            loop = asyncio.get_running_loop()
            link = await loop.run_in_executor(self._workers, self._probe, url)
            usable_for = link.usable_for() if link else 0
            if usable_for > 0:
                ttl = min(CACHE_SECONDS, usable_for)
            else:
                link = None
                ttl = RETRY_SECONDS
            if len(self._cache) >= MAX_ENTRIES:
                self._evict(next(iter(self._cache)))
            self._cache[url] = link, loop.call_later(ttl, self._evict, url)
            return link
        finally:
            self._pending.pop(url, None)

    async def lookup(self, url):
        if GITHUB_RELEASE.fullmatch(url) is None:
            return url
        if url in self._cache:
            link, _ = self._cache[url]
            if link is None:
                return url
            if link.usable_for() > 0:
                return link.url
            self._evict(url)

        loop = asyncio.get_running_loop()
        if url not in self._pending:
            if len(self._pending) >= MAX_PROBES:
                return url
            self._pending[url] = asyncio.create_task(self._resolve(url)), loop.time() + LOOKUP_TIMEOUT

        task, deadline = self._pending[url]
        remaining = deadline - loop.time()
        if remaining <= 0:
            return url
        done, _ = await asyncio.wait((task,), timeout=remaining)
        link = task.result() if done else None
        return link.url if link and link.usable_for() > 0 else url
