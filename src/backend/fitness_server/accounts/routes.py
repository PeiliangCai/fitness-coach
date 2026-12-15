import hashlib
import hmac
import secrets
import time
from typing import Annotated, Literal
from uuid import uuid4

from fastapi import APIRouter, Depends, Request, Response
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from pydantic import StringConstraints

from ..api.dependencies import Db
from ..api.errors import ApiError
from ..api.models import Identifier, Phone, RequestModel
from .sms import SMS_RESEND_SECONDS, SMS_TTL, SmsDeliveryUnknown, local_code_digest

router = APIRouter(prefix="/auth")
bearer = HTTPBearer(auto_error=False)
Credentials = Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)]
MAX_VERIFY_ATTEMPTS = 5


class SendSms(RequestModel):
    phone: Phone
    intent: Literal["login", "register"] | None = None

    @property
    def ready_state(self) -> str:
        # Older backends only verify legacy challenges in the ready state.
        return "bound_ready" if self.intent else "ready"


class VerifySms(SendSms):
    request_id: Identifier
    code: Annotated[str, StringConstraints(pattern=r"^[0-9]{6}$")]
    retry_key: Annotated[str, StringConstraints(pattern=r"^[0-9a-f]{64}$")] | None = None


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def receipt_token(data: VerifySms, nonce: str) -> str:
    # Reconstruct the original token on an exact retry while storing only its digest.
    proof = f"{data.request_id}:{data.code}:{data.retry_key}".encode("ascii")
    return hmac.digest(bytes.fromhex(nonce), proof, "sha256").hex()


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
    if count >= 5 or requester_count >= 30:
        raise ApiError(429, "SMS_RATE_LIMITED", "近期验证码请求已达上限，请晚些再试。", True)
    if latest is not None and now - latest < SMS_RESEND_SECONDS:
        raise ApiError(429, "SMS_RATE_LIMITED", f"请在 {SMS_RESEND_SECONDS - (now - latest)} 秒后重新获取验证码。", True)


@router.post("/sms")
def send_sms(data: SendSms, request: Request, db: Db):
    settings = request.app.state.settings
    if settings.allowed_phones and data.phone not in settings.allowed_phones:
        raise ApiError(403, "PHONE_NOT_ALLOWED", "此号码尚未加入内测。")
    provider = available_sms(request)
    now = int(time.time())
    expires_at = now + SMS_TTL
    request_id = str(uuid4())
    requester = request.client.host if request.client else "unknown"
    with db.write() as connection:
        if not settings.local_providers:
            check_send_limit(connection, data.phone, requester, now)
            connection.execute(
                "UPDATE sms_challenges SET state = 'delivery_unknown' WHERE phone = ? AND state = 'sending' AND created_at <= ?",
                (data.phone, now - SMS_RESEND_SECONDS),
            )
            # The real provider replaces earlier codes for the same number and scheme.
            connection.execute(
                "UPDATE sms_challenges SET state = 'superseded', code_digest = NULL "
                "WHERE phone = ? AND expires_at > ? AND state IN ('ready', 'bound_ready', 'verifying')",
                (data.phone, now),
            )
        connection.execute(
            "INSERT INTO sms_challenges(id, phone, requester, created_at, expires_at, state) VALUES (?, ?, ?, ?, ?, 'sending')",
            (request_id, data.phone, requester, now, expires_at),
        )
        if data.intent:
            connection.execute(
                "INSERT INTO sms_challenge_flows(challenge_id, intent) VALUES (?, ?)", (request_id, data.intent),
            )
    try:
        dev_code = provider.send(data.phone, request_id)
    except ApiError as error:
        state = "delivery_unknown" if isinstance(error, SmsDeliveryUnknown) else "failed"
        with db.write() as connection:
            connection.execute("UPDATE sms_challenges SET state = ? WHERE id = ? AND state = 'sending'", (state, request_id))
        raise
    code_digest = local_code_digest(request_id, dev_code) if settings.local_providers and dev_code is not None else None
    with db.write() as connection:
        updated = connection.execute(
            "UPDATE sms_challenges SET state = ?, code_digest = ? WHERE id = ? AND state = 'sending'",
            (data.ready_state, code_digest, request_id),
        ).rowcount
        if not updated:
            raise SmsDeliveryUnknown()
    result = {"requestId": request_id, "expiresIn": max(0, expires_at - int(time.time()))}
    if settings.local_providers and dev_code is not None:
        result["devCode"] = dev_code
    return result


@router.post("/verify")
def verify_sms(data: VerifySms, request: Request, response: Response, db: Db):
    provider = available_sms(request)
    now = int(time.time())
    failure = ApiError(400, "INVALID_SMS_CODE", "验证码错误、已使用或已过期。验证码失效后可重新获取。")
    response.headers["Cache-Control"] = "no-store"
    with db.write() as connection:
        row = connection.execute(
            "SELECT c.code_digest, c.expires_at, c.attempts, c.state, f.receipt_nonce "
            "FROM sms_challenges c LEFT JOIN sms_challenge_flows f ON f.challenge_id = c.id "
            "WHERE c.id = ? AND c.phone = ? AND f.intent IS ? AND c.expires_at > ?",
            (data.request_id, data.phone, data.intent, now),
        ).fetchone()
        if row is None:
            raise failure
        if row["state"] == "used" and data.retry_key and row["receipt_nonce"]:
            token = receipt_token(data, row["receipt_nonce"])
            session = connection.execute(
                "SELECT user_id FROM sessions WHERE token_digest = ? AND expires_at > ?", (digest(token), now),
            ).fetchone()
            if session:
                return {"token": token, "userId": session["user_id"], "phone": data.phone}
        if row["state"] == "verifying" and data.intent:
            raise ApiError(409, "SMS_VERIFICATION_IN_PROGRESS", "正在核验这条验证码，请稍后重试。", True)
        if row["state"] != data.ready_state or row["attempts"] >= MAX_VERIFY_ATTEMPTS:
            raise failure
        connection.execute("UPDATE sms_challenges SET state = 'verifying', attempts = attempts + 1 WHERE id = ?", (data.request_id,))
    try:
        confirmed = provider.verify(data.phone, data.request_id, data.code, row["code_digest"])
    except ApiError as error:
        confirmed = False
        failure = error

    account_error = None
    with db.write() as connection:
        current = connection.execute("SELECT state FROM sms_challenges WHERE id = ?", (data.request_id,)).fetchone()
        if current is None or current["state"] != "verifying":
            raise ApiError(400, "INVALID_SMS_CODE", "这条验证码已失效，请使用最新发送的验证码。")
        now = int(time.time())
        expired = now >= row["expires_at"]
        accepted = confirmed and not expired
        if accepted:
            connection.execute(
                "UPDATE sms_challenges SET state = 'used', code_digest = NULL WHERE id = ?", (data.request_id,),
            )
            existing = connection.execute("SELECT id FROM accounts WHERE phone = ?", (data.phone,)).fetchone()
            if existing and data.intent == "register":
                account_error = ApiError(409, "ACCOUNT_ALREADY_REGISTERED", "此手机号已注册，请登录。")
            elif existing is None and data.intent == "login":
                account_error = ApiError(409, "ACCOUNT_NOT_REGISTERED", "此手机号尚未注册，请先注册。")
            else:
                user_id = existing["id"] if existing else str(uuid4())
                if existing is None:
                    connection.execute("INSERT INTO accounts(id, phone) VALUES (?, ?)", (user_id, data.phone))
                nonce = secrets.token_hex(32) if data.intent and data.retry_key else None
                token = receipt_token(data, nonce) if nonce else secrets.token_urlsafe(32)
                if nonce:
                    connection.execute(
                        "UPDATE sms_challenge_flows SET receipt_nonce = ? WHERE challenge_id = ?", (nonce, data.request_id),
                    )
                connection.execute(
                    "INSERT INTO sessions (token_digest, user_id, expires_at) VALUES (?, ?, ?)",
                    (digest(token), user_id, now + 30 * 86_400),
                )
        else:
            state = data.ready_state
            if expired:
                state = "expired"
            elif row["attempts"] + 1 >= MAX_VERIFY_ATTEMPTS:
                state = "failed"
            connection.execute(
                "UPDATE sms_challenges SET state = ?, code_digest = ? WHERE id = ?",
                (state, row["code_digest"] if state == data.ready_state else None, data.request_id),
            )
    if not accepted:
        if expired:
            raise ApiError(400, "INVALID_SMS_CODE", "验证码已过期，请重新获取。")
        if state == "failed":
            raise ApiError(400, "INVALID_SMS_CODE", "验证码核验次数已用完，请重新获取。")
        raise failure
    if account_error:
        raise account_error
    return {"token": token, "userId": user_id, "phone": data.phone}


@router.post("/logout")
def logout(db: Db, user_id: Account, authorization: Credentials):
    with db.write() as connection:
        connection.execute("DELETE FROM sessions WHERE user_id = ? AND token_digest = ?", (user_id, digest(authorization.credentials)))
    return {"ok": True}
