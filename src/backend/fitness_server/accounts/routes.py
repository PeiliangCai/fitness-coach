import hashlib
import secrets
import time
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import StringConstraints

from ..api.dependencies import Db
from ..api.errors import ApiError
from ..api.models import Identifier, Phone, RequestModel
from .sms import SMS_TTL, local_code_digest

router = APIRouter(prefix="/auth")
bearer = HTTPBearer(auto_error=False)
Credentials = Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]


class SendSms(RequestModel):
    phone: Phone


class VerifySms(SendSms):
    request_id: Identifier
    code: Annotated[str, StringConstraints(pattern=r"^[0-9]{6}$")]


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def account(db: Db, authorization: Credentials) -> str:
    if authorization and authorization.scheme.lower() == "bearer" and len(authorization.credentials) <= 128:
        with db.connect() as connection:
            session = connection.execute(
                "SELECT user_id FROM sessions WHERE token_digest = ? AND expires_at > ?",
                (digest(authorization.credentials), int(time.time())),
            ).fetchone()
        if session:
            return session["user_id"]
    raise ApiError(401, "UNAUTHORIZED", "请登录后继续。")


Account = Annotated[str, Depends(account)]


def available_sms(request: Request):
    provider = request.app.state.sms
    if provider is None:
        raise ApiError(503, "SMS_NOT_CONFIGURED", "短信验证服务尚未配置。")
    return provider


def check_send_limit(connection, phone, requester, now):
    count, latest = connection.execute(
        "SELECT count(*), max(created_at) FROM sms_challenges WHERE phone = ? AND created_at > ?",
        (phone, now - 86_400),
    ).fetchone()
    requester_count = connection.execute(
        "SELECT count(*) FROM sms_challenges WHERE requester = ? AND created_at > ?",
        (requester, now - 86_400),
    ).fetchone()[0]
    if count >= 5 or requester_count >= 30 or (latest is not None and now - latest < 60):
        raise ApiError(429, "SMS_RATE_LIMITED", "验证码请求过于频繁，请稍后重试。", True)


@router.post("/sms")
def send_sms(data: SendSms, request: Request, db: Db):
    settings = request.app.state.settings
    if settings.allowed_phones and data.phone not in settings.allowed_phones:
        raise ApiError(403, "PHONE_NOT_ALLOWED", "此号码尚未加入内测。")
    provider = available_sms(request)
    now = int(time.time())
    request_id = str(uuid4())
    requester = request.client.host if request.client else "unknown"
    with db.write() as connection:
        if not settings.local_providers:
            check_send_limit(connection, data.phone, requester, now)
        connection.execute(
            "INSERT INTO sms_challenges(id, phone, requester, created_at, expires_at, state) VALUES (?, ?, ?, ?, ?, 'sending')",
            (request_id, data.phone, requester, now, now + SMS_TTL),
        )
    dev_code = provider.send(data.phone, request_id)
    with db.write() as connection:
        connection.execute(
            "UPDATE sms_challenges SET state = 'ready', code_digest = ? WHERE id = ?",
            (local_code_digest(request_id, dev_code) if dev_code is not None else None, request_id),
        )
    result = {"requestId": request_id, "expiresIn": SMS_TTL}
    if settings.local_providers and dev_code is not None:
        result["devCode"] = dev_code
    return result


@router.post("/verify")
def verify_sms(data: VerifySms, request: Request, db: Db):
    provider = available_sms(request)
    now = int(time.time())
    invalid = ApiError(400, "INVALID_SMS_CODE", "验证码错误、已使用或已过期。")
    with db.write() as connection:
        row = connection.execute(
            "SELECT code_digest FROM sms_challenges WHERE id = ? AND phone = ? AND state = 'ready' "
            "AND expires_at > ? AND attempts < 5",
            (data.request_id, data.phone, now),
        ).fetchone()
        if row is None:
            raise invalid
        connection.execute("UPDATE sms_challenges SET state = 'verifying', attempts = attempts + 1 WHERE id = ?", (data.request_id,))
    try:
        confirmed = provider.verify(data.phone, data.request_id, data.code, row["code_digest"])
    except ApiError:
        with db.write() as connection:
            connection.execute("UPDATE sms_challenges SET state = 'ready', attempts = attempts - 1 WHERE id = ?", (data.request_id,))
        raise

    token = secrets.token_urlsafe(32)
    with db.write() as connection:
        if confirmed:
            connection.execute("UPDATE sms_challenges SET state = 'used', code_digest = NULL WHERE id = ?", (data.request_id,))
            connection.execute("INSERT INTO accounts(id, phone) VALUES (?, ?) ON CONFLICT(phone) DO NOTHING", (str(uuid4()), data.phone))
            user_id = connection.execute("SELECT id FROM accounts WHERE phone = ?", (data.phone,)).fetchone()["id"]
            connection.execute(
                "INSERT INTO sessions (token_digest, user_id, expires_at) VALUES (?, ?, ?)",
                (digest(token), user_id, now + 30 * 86_400),
            )
        else:
            connection.execute("UPDATE sms_challenges SET state = 'ready' WHERE id = ?", (data.request_id,))
    if not confirmed:
        raise invalid
    return {"token": token, "userId": user_id, "phone": data.phone}


@router.post("/logout")
def logout(db: Db, user_id: Account, authorization: Credentials):
    with db.write() as connection:
        connection.execute("DELETE FROM sessions WHERE user_id = ? AND token_digest = ?", (user_id, digest(authorization.credentials)))
    return {"ok": True}
