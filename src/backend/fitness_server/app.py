import ipaddress
import sqlite3
from contextlib import asynccontextmanager

from fastapi import APIRouter, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException
from starlette.middleware.cors import CORSMiddleware

from .accounts import routes as account_routes
from .accounts.sms import sms_provider
from .api.errors import ApiError, error_response, handle_api_error, handle_http_error, handle_validation_error
from .billing import routes as wallet_routes
from .billing.purchases import apple_purchases
from .billing.wechat import wechat_pay
from .billing.wechat_orders import router as wechat_router
from .coaching import routes as coaching_routes
from .coaching.diagnostics import CoachingDiagnostics
from .coaching.providers import coaching_provider
from .downloads.routes import assets as download_assets, router as download_router
from .feedback import routes as feedback_routes
from .records import routes as record_routes
from .records.plans import PLAN_FEATURES_HEADER
from .settings import Settings
from .storage.database import Database
from .updates.github_redirects import GithubReleaseRedirects
from .updates.routes import router as update_router


def is_loopback(address):
    try:
        return ipaddress.ip_address(address).is_loopback
    except ValueError:
        return False


def create_app(settings: Settings | None = None, *, live_qa_provider=None, coaching_diagnostics_path=None):
    settings = settings or Settings.from_environment()
    if live_qa_provider is not None and settings.mode != "test":
        raise ValueError("真实模型验收只能使用隔离测试设置")
    database = Database(settings.db_path, settings.mode)

    @asynccontextmanager
    async def lifespan(app):
        database.initialize()
        app.state.settings = settings
        app.state.database = database
        app.state.sms = sms_provider(settings.local_providers)
        app.state.coaching = live_qa_provider if live_qa_provider is not None else coaching_provider(settings.local_providers)
        app.state.apple_purchases = apple_purchases(settings.mode)
        app.state.wechat = wechat_pay(settings.mode)
        diagnostics = CoachingDiagnostics(settings.mode, coaching_diagnostics_path)
        app.state.coaching_diagnostics = diagnostics
        redirects = GithubReleaseRedirects(settings.android_mirror_proxy)
        app.state.android_mirror_redirects = redirects
        try:
            yield
        finally:
            redirects.close()
            diagnostics.close()

    api = FastAPI(
        title="Fitness Coach API", version="1", lifespan=lifespan, redirect_slashes=False,
        docs_url="/docs" if settings.local_providers else None,
        openapi_url="/openapi.json" if settings.local_providers else None, redoc_url=None,
    )
    api.add_exception_handler(ApiError, handle_api_error)
    api.add_exception_handler(RequestValidationError, handle_validation_error)
    api.add_exception_handler(HTTPException, handle_http_error)

    @api.exception_handler(sqlite3.OperationalError)
    async def storage_error(_: Request, error: sqlite3.OperationalError):
        if getattr(error, "sqlite_errorname", "") in {"SQLITE_BUSY", "SQLITE_LOCKED"} or "database is locked" in str(error):
            return error_response(ApiError(503, "STORAGE_BUSY", "服务暂时繁忙，请重试原请求。", True))
        return error_response(ApiError(500, "STORAGE_ERROR", "服务暂时无法保存记录。", True))

    if settings.local_providers:
        @api.middleware("http")
        async def local_only(request: Request, call_next):
            if request.client is None or not is_loopback(request.client.host):
                return error_response(ApiError(403, "LOCAL_ONLY", "本机开发和测试实例仅接受环回连接。"))
            return await call_next(request)

    if settings.cors_origins:
        api.add_middleware(CORSMiddleware, allow_origins=list(settings.cors_origins), allow_methods=["GET", "POST"],
                           allow_headers=["Authorization", "Content-Type", PLAN_FEATURES_HEADER])

    v1 = APIRouter(prefix="/api/v1")

    @v1.get("/health")
    def health(request: Request):
        mode = getattr(request.app.state.coaching, "coach_mode", "unavailable")
        result = {"status": "ok", "coachMode": mode}
        if live_qa_provider is not None:
            result["liveModelQa"] = True
        elif settings.mode == "test" and mode == "fixed":
            result["testMode"] = True
        return result

    for router in (account_routes.router, record_routes.router, wallet_routes.router, wechat_router,
                   coaching_routes.router, feedback_routes.router, update_router):
        v1.include_router(router)
    api.include_router(v1)
    api.include_router(download_router)
    api.mount("/download/assets", download_assets)
    return api
