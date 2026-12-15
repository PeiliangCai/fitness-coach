import argparse
import asyncio
import sys
from contextlib import asynccontextmanager
from dataclasses import dataclass
from hashlib import sha256
from pathlib import Path

import httpx

from .mirror_store import check_https_url, read_mirrors, redirect_https_url, write_mirrors
from .publish import private_directory, release_lock
from .release import (
    InvalidRelease, android_release_directory, current_artifact, decode_manifest, json_bytes, open_regular, read_manifest,
)


VERIFY_TIMEOUT = 180.0
RANGE_SAMPLE_BYTES = 4096
REDIRECT_STATUSES = {301, 302, 303, 307, 308}


@dataclass(frozen=True)
class MirrorArtifact:
    name: str
    url: str
    digest: str
    size: int
    start: int
    sample: bytes


def mirror_artifact(directory, release, spec, url):
    collection, field, suffix, name = spec
    path, info = current_artifact(directory, release, collection, field, suffix)
    size = info.st_size
    if size < 2:
        raise InvalidRelease(f"{name} is too small to verify a nonzero byte range")
    start = size // 2
    length = min(size - start, RANGE_SAMPLE_BYTES)
    with open_regular(path) as source:
        source.seek(start)
        sample = source.read(length)
    if len(sample) != length:
        raise InvalidRelease(f"Could not read a full byte range from the local {name}")
    return MirrorArtifact(name, check_https_url(url, permanent=True), release[f"{field}Sha256"], size, start, sample)


@asynccontextmanager
async def mirror_response(client, url, headers):
    for _ in range(6):
        # Each URL must work for a new anonymous downloader, even across redirects.
        client.cookies.clear()
        async with client.stream("GET", url, headers={"Accept-Encoding": "identity", **headers}) as response:
            if response.status_code not in REDIRECT_STATUSES:
                yield response
                return
            locations = response.headers.get_list("location")
            if len(locations) != 1 or not locations[0]:
                raise InvalidRelease("Mirror redirect has no single destination")
            try:
                url = redirect_https_url(url, locations[0])
            except ValueError as error:
                raise InvalidRelease("Mirror redirect must point to HTTPS without credentials") from error
    raise InvalidRelease("Mirror redirected too many times")


def check_response(response, status, size):
    if response.status_code != status:
        raise InvalidRelease(f"Expected HTTP {status}, got {response.status_code}")
    if response.headers.get("content-encoding", "identity").lower() != "identity":
        raise InvalidRelease("Mirror returned an encoded representation")
    length = response.headers.get("content-length")
    if length is not None and length != str(size):
        raise InvalidRelease("Mirror returned the wrong Content-Length")


async def verify_artifact(client, artifact):
    digest = sha256()
    size = 0
    async with mirror_response(client, artifact.url, {}) as response:
        check_response(response, 200, artifact.size)
        async for block in response.aiter_raw():
            size += len(block)
            if size > artifact.size:
                raise InvalidRelease("Mirror contains more bytes than the published file")
            digest.update(block)
        if size != artifact.size or digest.hexdigest() != artifact.digest:
            raise InvalidRelease("Mirror bytes or SHA-256 do not match the published file")

    end = artifact.start + len(artifact.sample) - 1
    async with mirror_response(client, artifact.url, {"Range": f"bytes={artifact.start}-{end}"}) as response:
        check_response(response, 206, len(artifact.sample))
        if response.headers.get("content-range") != f"bytes {artifact.start}-{end}/{artifact.size}":
            raise InvalidRelease("Mirror returned the wrong Content-Range")
        offset = 0
        async for block in response.aiter_raw():
            if block != artifact.sample[offset:offset + len(block)]:
                raise InvalidRelease("Mirror range bytes do not match the published file")
            offset += len(block)
        if offset != len(artifact.sample):
            raise InvalidRelease("Mirror returned an incomplete byte range")


async def verify_mirrors(artifacts):
    timeout = httpx.Timeout(15.0, connect=10.0)
    try:
        client = httpx.AsyncClient(timeout=timeout, trust_env=True, follow_redirects=False)
    except (ValueError, ImportError, httpx.InvalidURL) as error:
        raise InvalidRelease("Could not configure mirror verification. Check the environment proxy and TLS settings") from error
    async with client:
        for artifact in artifacts:
            try:
                await asyncio.wait_for(verify_artifact(client, artifact), VERIFY_TIMEOUT)
            except (asyncio.TimeoutError, httpx.TimeoutException) as error:
                raise InvalidRelease(f"{artifact.name} mirror verification timed out") from error
            except (httpx.HTTPError, httpx.InvalidURL) as error:
                raise InvalidRelease(f"Could not fetch the {artifact.name} mirror ({type(error).__name__})") from error
            except InvalidRelease as error:
                raise InvalidRelease(f"{artifact.name} mirror verification failed: {error}") from error


def configure_mirrors(directory, *, apk_url=None, web_url=None, disable=False):
    if sys.platform != "linux":
        raise InvalidRelease("Run the Android mirror publisher in Linux or WSL")
    directory = directory.expanduser().absolute()
    private_directory(directory)
    if disable:
        with release_lock(directory):
            write_mirrors(directory, {})
        return {}

    with release_lock(directory):
        manifest = read_manifest(directory)
        release, _, _ = decode_manifest(manifest)
        mirrors, revision = read_mirrors(directory)
        artifacts = [
            mirror_artifact(directory, release, spec, url)
            for url, spec in (
                (apk_url, ("packages", "apk", "apk", "APK")),
                (web_url, ("bundles", "web", "zip", "Web ZIP")),
            )
            if url is not None
        ]

    asyncio.run(verify_mirrors(artifacts))
    with release_lock(directory):
        current_mirrors, current_revision = read_mirrors(directory)
        if read_manifest(directory) != manifest or current_revision != revision or current_mirrors != mirrors:
            raise InvalidRelease("The Android release or mirror map changed during verification. Retry with the current files")
        current_artifact(directory, release, "packages", "apk", "apk")
        current_artifact(directory, release, "bundles", "web", "zip")
        mirrors.update((artifact.digest, artifact.url) for artifact in artifacts)
        write_mirrors(directory, mirrors)
    return mirrors


def main():
    parser = argparse.ArgumentParser(description="Verify and publish Android download mirrors for the current release.")
    parser.add_argument("--release-dir", type=Path, default=android_release_directory(), help="Private Linux release directory")
    parser.add_argument("--apk-url", help="Permanent HTTPS download URL for the current APK")
    parser.add_argument("--web-url", help="Permanent HTTPS download URL for the current web ZIP")
    parser.add_argument("--disable", action="store_true", help="Remove all published mirrors and use the origin files")
    args = parser.parse_args()
    if args.disable == (args.apk_url is not None or args.web_url is not None):
        parser.error("Provide --apk-url, --web-url, or both, or use --disable by itself")
    try:
        mirrors = configure_mirrors(args.release_dir, apk_url=args.apk_url, web_url=args.web_url, disable=args.disable)
    except (OSError, InvalidRelease) as error:
        parser.exit(1, f"Mirror publishing failed: {error}\n")
    print(json_bytes(mirrors).decode())


if __name__ == "__main__":
    main()
