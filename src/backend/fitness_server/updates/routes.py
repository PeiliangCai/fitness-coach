import asyncio
import re
from urllib.parse import urlsplit
from zipfile import BadZipFile, ZipFile
from zlib import error as DecompressionError

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response

from ..api.errors import ApiError, error_response
from .apk import apk_version
from .mirror_store import available_mirrors, mirror_url
from .release import (
    DIGEST, InvalidRelease, artifact, current_artifact, current_installation, decode_manifest, open_regular, read_manifest,
)


router = APIRouter(prefix="/updates/android", include_in_schema=False)
APK_MIME = "application/vnd.android.package-archive"
APK_FILENAME_LABEL = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]{0,79}")
MUTABLE_CACHE = "no-store"
IMMUTABLE_CACHE = "public, max-age=31536000, immutable"
MIRROR_HINTS_HEADER = "X-Fitness-Mirror-Hints"


class InstallResponse(FileResponse):
    def _should_use_range(self, http_if_range: str) -> bool:
        # Two APKs published in the same second can share a Last-Modified value.
        return http_if_range == self.headers["etag"]


def apk_download_stem(version, label):
    if APK_FILENAME_LABEL.fullmatch(label):
        return f"fitness-coach-{label}-{version}"
    return f"fitness-coach-{version}"


def update_error(unavailable=False):
    if unavailable:
        error = ApiError(503, "ANDROID_UPDATE_UNAVAILABLE", "Android 更新暂不可用。", True)
    else:
        error = ApiError(404, "ANDROID_UPDATE_NOT_FOUND", "没有找到 Android 更新文件。")
    response = error_response(error)
    response.headers["Cache-Control"] = MUTABLE_CACHE
    return response


def manifest_snapshot(directory, include_mirrors):
    content = read_manifest(directory)
    release, _, _ = decode_manifest(content)
    current_artifact(directory, release, "bundles", "web", "zip")
    current_artifact(directory, release, "packages", "apk", "apk")
    if not include_mirrors:
        return content, {}

    mirrors = available_mirrors(directory)
    digests = {"Apk": release["apkSha256"], "Web": release["webSha256"]}
    return content, {kind: mirrors[digest] for kind, digest in digests.items() if digest in mirrors}


@router.api_route("/manifest.json", methods=["GET", "HEAD"])
async def manifest(request: Request):
    state = request.app.state
    include_mirrors = request.method == "GET" and request.headers.get(MIRROR_HINTS_HEADER) == "1"
    try:
        content, urls = await run_in_threadpool(manifest_snapshot, state.settings.android_release_dir, include_mirrors)
    except FileNotFoundError:
        return update_error()
    except (OSError, InvalidRelease):
        return update_error(unavailable=True)

    headers = {"Cache-Control": MUTABLE_CACHE, "Content-Length": str(len(content))}
    if include_mirrors:
        headers[MIRROR_HINTS_HEADER] = "1"
    if urls:
        redirects = state.android_mirror_redirects
        assets = await asyncio.gather(*(redirects.lookup(url) for url in urls.values()), return_exceptions=True)
        for (kind, url), asset in zip(urls.items(), assets, strict=True):
            headers[f"X-Fitness-{kind}-Mirror"] = url
            if isinstance(asset, str) and asset != url:
                headers[f"X-Fitness-{kind}-CDN"] = asset
    return Response(
        content if request.method == "GET" else b"",
        media_type="application/json",
        headers=headers,
    )


def installation_snapshot(directory, source):
    release, path, info = current_installation(directory)
    url = mirror_url(directory, release["apkSha256"]) if source != "origin" else None
    return release, path, info, url


@router.api_route("/install.apk", methods=["GET", "HEAD"])
async def install(request: Request):
    state = request.app.state
    source = request.query_params.get("source")
    try:
        release, path, info, url = await run_in_threadpool(
            installation_snapshot, state.settings.android_release_dir, source,
        )
    except FileNotFoundError:
        return update_error()
    except (OSError, InvalidRelease):
        return update_error(unavailable=True)
    if source == "browser" and url and urlsplit(url).hostname.rstrip(".") in {"github.com", "www.github.com"}:
        asset = await state.android_mirror_redirects.lookup(url)
        url = asset if asset != url else None
    if url is not None:
        return RedirectResponse(url, status_code=307, headers={"Cache-Control": MUTABLE_CACHE})
    name = apk_download_stem(release["nativeVersion"], release["nativeLabel"])
    return InstallResponse(
        path, media_type=APK_MIME, filename=f"{name}.apk", stat_result=info,
        headers={"Cache-Control": MUTABLE_CACHE, "ETag": f'"{release["apkSha256"]}"'},
    )


@router.get("/mirrors/{digest}")
async def mirror(request: Request, digest: str):
    if not DIGEST.fullmatch(digest):
        return update_error()
    url = await run_in_threadpool(mirror_url, request.app.state.settings.android_release_dir, digest)
    headers = {"Cache-Control": MUTABLE_CACHE}
    if url is None:
        return Response(status_code=204, headers=headers)
    url = await request.app.state.android_mirror_redirects.lookup(url)
    return JSONResponse({"url": url}, headers=headers)


def immutable_response(path, info, digest, mime_type, download_name):
    return FileResponse(
        path, media_type=mime_type, filename=download_name, stat_result=info,
        headers={"Cache-Control": IMMUTABLE_CACHE, "ETag": f'"{digest}"'},
    )


def immutable_artifact(request, digest, collection, suffix, mime_type, download_name):
    if not DIGEST.fullmatch(digest):
        return update_error()
    directory = request.app.state.settings.android_release_dir
    try:
        path, info = artifact(directory, collection, f"{digest}.{suffix}")
    except (FileNotFoundError, InvalidRelease):
        return update_error()
    except OSError:
        return update_error(unavailable=True)
    return immutable_response(path, info, digest, mime_type, download_name)


@router.api_route("/downloads/{filename}.apk", methods=["GET", "HEAD"])
def download(request: Request, filename: str):
    name, _, digest = filename.rpartition("-")
    if not name.startswith("fitness-coach-") or not DIGEST.fullmatch(digest):
        return update_error()
    directory = request.app.state.settings.android_release_dir
    try:
        path, info = artifact(directory, "packages", f"{digest}.apk")
        # The APK holds the version even after a newer manifest is published.
        with open_regular(path) as source, ZipFile(source) as archive:
            version, label = apk_version(archive)
    except (FileNotFoundError, InvalidRelease, BadZipFile, DecompressionError, EOFError, RuntimeError):
        return update_error()
    except OSError:
        return update_error(unavailable=True)
    if type(version) is not int or version <= 0 or not isinstance(label, str) or name != apk_download_stem(version, label):
        return update_error()
    return immutable_response(path, info, digest, APK_MIME, f"{name}.apk")


@router.api_route("/packages/{digest}.apk", methods=["GET", "HEAD"])
def package(request: Request, digest: str):
    return immutable_artifact(request, digest, "packages", "apk", APK_MIME, "fitness-coach.apk")


@router.api_route("/bundles/{digest}.zip", methods=["GET", "HEAD"])
def bundle(request: Request, digest: str):
    return immutable_artifact(request, digest, "bundles", "zip", "application/zip", "fitness-coach-web.zip")
