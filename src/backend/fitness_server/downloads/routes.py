from html import escape
from mimetypes import add_type
from pathlib import Path
from string import Template

from fastapi import APIRouter, Request
from fastapi.responses import HTMLResponse
from fastapi.staticfiles import StaticFiles

from ..updates.mirror_store import mirror_url
from ..updates.release import InvalidRelease, current_installation
from ..updates.routes import apk_download_stem


directory = Path(__file__).resolve().parent
add_type("image/webp", ".webp")
assets = StaticFiles(directory=directory / "assets")
router = APIRouter(include_in_schema=False)
page = Template((directory / "index.html").read_text(encoding="utf-8"))

INSTALL_URL = "/api/v1/updates/android/install.apk"
BROWSER_URL = f"{INSTALL_URL}?source=browser"
ORIGIN_URL = f"{INSTALL_URL}?source=origin"

AVAILABLE = Template("""<div class="download-actions">
          <a class="download-button" href="$install_url" aria-describedby="download-status">
            <span class="download-icon" aria-hidden="true"></span>
            下载 Android APK
          </a>$backup
        </div>
        <p class="download-status" id="download-status" role="status">$hint</p>
        <button class="download-copy" type="button" data-copy-url="$origin_url" hidden>复制原站链接</button>
        <span class="download-copy-status" role="status"></span>
        <label class="download-address" hidden>
          原站链接
          <input type="url" readonly>
        </label>
        <div class="download-resume" data-apk-url="$apk_url" data-apk-digest="$apk_digest" data-apk-bytes="$apk_bytes" hidden>
          <button class="download-backup" type="button" data-apk-start aria-describedby="apk-resume-status">断点下载（原站）</button>
          <a class="download-backup" data-apk-save download="$apk_name" hidden>保存安装包</a>
          <div class="download-resume-progress" data-apk-progress hidden>
            <progress aria-label="安装包下载进度"></progress>
            <span data-apk-received aria-hidden="true"></span>
          </div>
          <p class="download-resume-status" id="apk-resume-status" role="status"></p>
        </div>
        <ul class="release-info" aria-label="安装包信息">
          <li>版本 $version</li>
          <li>构建 $build</li>
          <li>$size</li>
        </ul>
        <script src="/download/assets/download.js?v=2" defer></script>
        <script type="module" src="/download/assets/apk-download-page.mjs?v=1"></script>""")
BACKUP = Template("""
          <a class="download-backup" href="$origin_url" aria-describedby="download-status">备用下载（原站）</a>""")
UNAVAILABLE = '<p class="download-unavailable">原站的 Android 安装包暂不可用。</p>'

PAGE_HEADERS = {
    "Cache-Control": "no-store",
    "Content-Security-Policy": (
        "default-src 'none'; img-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; "
        "form-action 'none'; frame-ancestors 'none'"
    ),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
}


def format_size(byte_count):
    if byte_count >= 1024 ** 2:
        return f"{byte_count / (1024 ** 2):.2f} MiB"
    if byte_count >= 1024:
        return f"{byte_count / 1024:.1f} KiB"
    return f"{byte_count} B"


@router.api_route("/download", methods=["GET", "HEAD"], response_class=HTMLResponse)
def download_page(request: Request):
    releases = request.app.state.settings.android_release_dir
    try:
        release, _, info = current_installation(releases)
    except (OSError, InvalidRelease):
        action = UNAVAILABLE
        status = 503
    else:
        digest = release["apkSha256"]
        has_mirror = bool(mirror_url(releases, digest))
        action = AVAILABLE.substitute(
            install_url=BROWSER_URL,
            origin_url=ORIGIN_URL,
            version=escape(release["nativeLabel"]),
            build=release["nativeVersion"],
            size=format_size(info.st_size),
            apk_url=f"/api/v1/updates/android/packages/{digest}.apk",
            apk_digest=digest,
            apk_bytes=info.st_size,
            apk_name=f'{apk_download_stem(release["nativeVersion"], release["nativeLabel"])}.apk',
            backup=BACKUP.substitute(origin_url=ORIGIN_URL) if has_mirror else "",
            hint=("若浏览器提示下载失败，可返回本页点「备用下载（原站）」。" if has_mirror
                  else "下载后，可在浏览器的下载列表中找到安装包。"),
        )
        status = 200
    content = page.substitute(download_action=action).encode("utf-8")
    return HTMLResponse(
        content if request.method == "GET" else b"",
        status_code=status,
        headers={**PAGE_HEADERS, "Content-Length": str(len(content))},
    )
