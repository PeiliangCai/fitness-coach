import json
import os
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

from alibabacloud_dypnsapi20170525.client import Client
from alibabacloud_dypnsapi20170525.models import (
    CheckSmsVerifyCodeResponse, CheckSmsVerifyCodeResponseBody, CheckSmsVerifyCodeResponseBodyModel,
    SendSmsVerifyCodeResponse, SendSmsVerifyCodeResponseBody, SendSmsVerifyCodeResponseBodyModel,
)
from fastapi.testclient import TestClient

from fitness_server.accounts.sms import SMS_RESEND_SECONDS, SMS_TTL, AliyunSms, sms_provider
from fitness_server.app import create_app
from fitness_server.settings import Settings

PHONE = "+8619800000011"
OTHER = "+8619900000022"
PUBLIC_PHONE = "+8619800000099"
PUBLIC_OTHER = "+8619900000098"
CODE = "912345"
RETRY_KEY = "a1" * 32
PREFIX = "/api/v1"


def send_response(code="OK", success=True):
    return SendSmsVerifyCodeResponse(status_code=200, body=SendSmsVerifyCodeResponseBody(
        code=code, success=success, model=SendSmsVerifyCodeResponseBodyModel(verify_code=CODE),
    ))


def check_response(result="PASS", request_id=None, *, code="OK", success=True, http_status=200):
    return CheckSmsVerifyCodeResponse(status_code=http_status, body=CheckSmsVerifyCodeResponseBody(
        code=code, success=success, model=CheckSmsVerifyCodeResponseBodyModel(out_id=request_id, verify_result=result),
    ))


class ProductionSmsTest(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        directory = stack.enter_context(TemporaryDirectory())
        self.settings = Settings("production", Path(directory) / "sms.sqlite3", frozenset({PHONE, OTHER}))
        self.now = 1_796_000_000
        stack.enter_context(patch("fitness_server.accounts.routes.time", SimpleNamespace(time=lambda: self.now)))
        self.sdk = Mock(spec=Client)
        self.sdk.send_sms_verify_code_with_options.return_value = send_response()
        self.sdk.check_sms_verify_code_with_options.return_value = check_response()
        fixture_env = {
            "ALIBABA_CLOUD_ACCESS_KEY_ID": "test-access-id", "ALIBABA_CLOUD_ACCESS_KEY_SECRET": "test-access-secret",
            "FITNESS_SMS_SIGN": "测试签名", "FITNESS_SMS_TEMPLATE": "test-template", "FITNESS_SMS_SCHEME": "test-scheme",
            "FITNESS_SMS_TEMPLATE_PARAMETERS": '{"code":"##code##","min":"5"}',
        }
        with patch.dict(os.environ, fixture_env, clear=True), patch(
            "alibabacloud_dypnsapi20170525.client.Client", return_value=self.sdk,
        ) as factory:
            provider = sms_provider(local=False)
        self.assertIsInstance(provider, AliyunSms)
        self.assertEqual(factory.call_args.args[0].endpoint, "dypnsapi.aliyuncs.com")
        provider_factory = stack.enter_context(patch("fitness_server.app.sms_provider", return_value=provider))
        for name in ("coaching_provider", "apple_purchases", "wechat_pay"):
            stack.enter_context(patch(f"fitness_server.app.{name}", return_value=None))
        self.app = create_app(self.settings)
        self.client = stack.enter_context(TestClient(self.app, client=("127.0.0.1", 5040)))
        provider_factory.assert_called_once_with(False)

    def request(self, phone=PHONE, *, intent=None):
        body = {"phone": phone}
        if intent is not None:
            body["intent"] = intent
        return self.client.post(f"{PREFIX}/auth/sms", json=body)

    def verify(self, request_id, phone=PHONE, *, intent=None, code=CODE, retry_key=None):
        body = {"phone": phone, "requestId": request_id, "code": code}
        if intent is not None:
            body["intent"] = intent
        if retry_key is not None:
            body["retryKey"] = retry_key
        return self.client.post(f"{PREFIX}/auth/verify", json=body)

    def state(self, request_id):
        with self.app.state.database.connect() as connection:
            row = connection.execute("SELECT state, attempts, code_digest FROM sms_challenges WHERE id = ?", (request_id,)).fetchone()
            return (row["state"], row["attempts"], row["code_digest"])

    def test_official_request_fields_and_same_phone_recovery(self):
        challenge = self.request().raise_for_status().json()
        self.assertEqual(set(challenge), {"requestId", "expiresIn"})
        self.assertEqual(challenge["expiresIn"], SMS_TTL)
        request_id = challenge["requestId"]
        send, runtime = self.sdk.send_sms_verify_code_with_options.call_args.args
        self.assertEqual((send.phone_number, send.country_code, send.out_id), (PHONE[3:], "86", request_id))
        self.assertEqual((send.sign_name, send.template_code, send.scheme_name), ("测试签名", "test-template", "test-scheme"))
        self.assertEqual(json.loads(send.template_param), {"code": "##code##", "min": "5"})
        self.assertEqual((send.code_length, send.code_type, send.valid_time, send.duplicate_policy), (6, 1, SMS_TTL, 1))
        self.assertFalse(send.return_verify_code)
        self.assertEqual(send.auto_retry, 0)
        self.assertFalse(runtime.autoretry)
        self.assertEqual(self.state(request_id), ("ready", 0, None))

        self.assertEqual(self.verify(request_id, OTHER).status_code, 400)
        self.sdk.check_sms_verify_code_with_options.assert_not_called()
        self.sdk.check_sms_verify_code_with_options.return_value = check_response(request_id=request_id)
        owner = self.verify(request_id).raise_for_status().json()
        check, runtime = self.sdk.check_sms_verify_code_with_options.call_args.args
        self.assertEqual((check.phone_number, check.country_code, check.out_id, check.scheme_name, check.verify_code),
                         (PHONE[3:], "86", request_id, "test-scheme", CODE))
        self.assertFalse(runtime.autoretry)
        self.assertEqual(self.state(request_id), ("used", 1, None))
        self.assertEqual(self.verify(request_id).status_code, 400)
        self.sdk.check_sms_verify_code_with_options.assert_called_once()

        entry = {"nickname": "合成旧档案"}
        result = self.client.post(f"{PREFIX}/sync", headers={"Authorization": f"Bearer {owner['token']}"}, json={"mutations": [{
            "operationId": str(uuid4()), "kind": "profile", "id": "main", "data": entry, "baseVersion": 0, "deleted": False,
        }]}).raise_for_status().json()
        self.assertEqual(result["results"][0]["status"], "applied")
        self.now += SMS_RESEND_SECONDS
        fresh = self.request().raise_for_status().json()["requestId"]
        self.assertNotEqual(fresh, request_id)
        self.sdk.check_sms_verify_code_with_options.return_value = check_response(request_id=fresh)
        recovered = self.verify(fresh).raise_for_status().json()
        self.assertEqual(recovered["userId"], owner["userId"])
        self.assertNotEqual(recovered["token"], owner["token"])
        cloud = self.client.get(f"{PREFIX}/records", headers={"Authorization": f"Bearer {recovered['token']}"}).raise_for_status().json()
        self.assertEqual(cloud["records"][0]["data"], entry)

    def test_failed_and_unknown_delivery_hold_cooldown(self):
        send = self.sdk.send_sms_verify_code_with_options
        send.side_effect = [TimeoutError("sdk-synthetic-private-details"), send_response("LIMIT_CONTROL", False),
                            SendSmsVerifyCodeResponse(status_code=200), send_response({"unexpected": True}),
                            send_response()]
        previous_ids = set()
        for code, state in [("SMS_DELIVERY_UNKNOWN", "delivery_unknown"), ("SMS_SEND_FAILED", "failed"),
                            ("SMS_DELIVERY_UNKNOWN", "delivery_unknown"), ("SMS_DELIVERY_UNKNOWN", "delivery_unknown")]:
            failure = self.request()
            self.assertEqual((failure.status_code, failure.json()["code"]), (503, code))
            self.assertNotIn("sdk-synthetic-private-details", failure.text)
            self.assertNotIn("requestId", failure.json())
            self.assertNotIn("devCode", failure.json())
            request_id = send.call_args.args[0].out_id
            self.assertNotIn(request_id, previous_ids)
            previous_ids.add(request_id)
            self.assertEqual(self.state(request_id), (state, 0, None))
            self.assertEqual(self.verify(request_id).status_code, 400)
            self.now += SMS_RESEND_SECONDS - 1
            blocked = self.request()
            self.assertEqual((blocked.status_code, blocked.json()["code"]), (429, "SMS_RATE_LIMITED"))
            self.assertIn("1 秒", blocked.json()["message"])
            self.now += 1
        self.sdk.check_sms_verify_code_with_options.assert_not_called()
        fresh = self.request().raise_for_status().json()["requestId"]
        self.assertNotIn(fresh, previous_ids)
        self.assertEqual(send.call_count, 5)

    def test_abandoned_sending_row_stays_unusable_after_new_request(self):
        old = "abandoned-send"
        with self.app.state.database.write() as connection:
            connection.execute(
                "INSERT INTO sms_challenges(id, phone, requester, created_at, expires_at, state) VALUES (?, ?, ?, ?, ?, 'sending')",
                (old, PHONE, "127.0.0.1", self.now - SMS_RESEND_SECONDS, self.now + SMS_TTL),
            )
        fresh = self.request().raise_for_status().json()["requestId"]
        self.assertEqual(self.state(old), ("delivery_unknown", 0, None))
        self.assertEqual(self.verify(old).status_code, 400)
        self.sdk.check_sms_verify_code_with_options.assert_not_called()
        self.verify(fresh).raise_for_status()

    def test_verification_failures_consume_attempts_and_allow_new_challenge(self):
        request_id = self.request().raise_for_status().json()["requestId"]
        check = self.sdk.check_sms_verify_code_with_options
        check.side_effect = [TimeoutError("sdk-synthetic-private-details"), check_response(request_id="other-request"),
                             check_response("FAIL"), check_response(request_id=request_id, http_status=500),
                             check_response(request_id=request_id, code="LIMIT_CONTROL", success=False)]
        expected = [(503, "SMS_VERIFICATION_UNAVAILABLE"), (400, "INVALID_SMS_CODE"), (400, "INVALID_SMS_CODE"),
                    (503, "SMS_VERIFICATION_UNAVAILABLE"), (400, "INVALID_SMS_CODE")]
        for attempt, status_and_code in enumerate(expected, 1):
            response = self.verify(request_id)
            self.assertEqual((response.status_code, response.json()["code"]), status_and_code)
            self.assertNotIn("token", response.json())
            self.assertNotIn("sdk-synthetic-private-details", response.text)
            self.assertEqual(self.state(request_id), ("failed" if attempt == 5 else "ready", attempt, None))
        self.assertIn("请重新获取", response.json()["message"])
        self.assertEqual(self.verify(request_id).status_code, 400)
        self.assertEqual(check.call_count, 5)
        self.now += SMS_RESEND_SECONDS
        fresh = self.request().raise_for_status().json()["requestId"]
        check.side_effect = None
        check.return_value = check_response(request_id=fresh)
        self.verify(fresh).raise_for_status()

    def test_expired_challenge_and_late_pass_never_issue_session(self):
        old = self.request().raise_for_status().json()["requestId"]
        self.now += SMS_TTL
        self.assertEqual(self.verify(old).status_code, 400)
        self.sdk.check_sms_verify_code_with_options.assert_not_called()
        fresh = self.request().raise_for_status().json()["requestId"]

        def late_pass(*_args):
            self.now += SMS_TTL
            return check_response(request_id=fresh)

        self.sdk.check_sms_verify_code_with_options.side_effect = late_pass
        response = self.verify(fresh)
        self.assertEqual((response.status_code, response.json()["code"]), (400, "INVALID_SMS_CODE"))
        self.assertEqual(self.state(fresh), ("expired", 1, None))
        with self.app.state.database.connect() as connection:
            self.assertEqual(connection.execute("SELECT count(*) FROM sessions").fetchone()[0], 0)

    def test_phone_allowlist_and_rolling_rate_limits(self):
        self.assertEqual(self.request("+8619800000099").status_code, 403)
        self.sdk.send_sms_verify_code_with_options.assert_not_called()
        for intent in (None, "register", "login", "register", "login"):
            self.request(intent=intent).raise_for_status()
            self.now += SMS_RESEND_SECONDS
        self.assertEqual(self.request(intent="register").status_code, 429)
        self.assertEqual(self.sdk.send_sms_verify_code_with_options.call_count, 5)
        self.now += 86_400
        self.request().raise_for_status()

        # The standalone production app still permits its general configuration.
        self.app.state.settings = replace(self.settings, allowed_phones=frozenset())
        for suffix in range(29):
            self.request(f"+8619800001{suffix:03}").raise_for_status()
        self.assertEqual(self.request("+8619800001999").status_code, 429)
        self.assertEqual(self.sdk.send_sms_verify_code_with_options.call_count, 35)

    def test_account_status_requires_proof_for_the_selected_intent(self):
        legacy = self.request().raise_for_status().json()["requestId"]
        self.assertEqual(self.verify(legacy, intent="register").json()["code"], "INVALID_SMS_CODE")
        self.verify(legacy).raise_for_status()
        self.now += SMS_RESEND_SECONDS
        registered = self.request(intent="register").raise_for_status().json()
        unregistered = self.request(OTHER, intent="register").raise_for_status().json()
        self.assertEqual(set(registered), set(unregistered))
        self.assertEqual(registered["expiresIn"], unregistered["expiresIn"])

        challenge = registered["requestId"]
        check = self.sdk.check_sms_verify_code_with_options
        check.reset_mock()
        for mismatched in (None, "login"):
            error = self.verify(challenge, intent=mismatched)
            self.assertEqual((error.status_code, error.json()["code"]), (400, "INVALID_SMS_CODE"))
        check.assert_not_called()
        self.assertEqual(self.state(challenge), ("bound_ready", 0, None))
        check.return_value = check_response("FAIL")
        for phone, request_id in ((PHONE, challenge), (OTHER, unregistered["requestId"])):
            failed = self.verify(request_id, phone, intent="register", code="000000")
            self.assertEqual((failed.status_code, failed.json()["code"]), (400, "INVALID_SMS_CODE"))
        check.return_value = check_response()
        self.assertEqual(self.verify(challenge, intent="register").json()["code"], "ACCOUNT_ALREADY_REGISTERED")
        self.assertEqual(self.verify(challenge, intent="register").json()["code"], "INVALID_SMS_CODE")
        self.assertEqual(self.verify(unregistered["requestId"], OTHER, intent="register").status_code, 200)

    def test_startup_adds_flow_storage_without_discarding_a_legacy_challenge(self):
        request_id = self.request().raise_for_status().json()["requestId"]
        database = self.app.state.database
        with database.write() as connection:
            connection.execute("DROP TABLE sms_challenge_flows")
        database.initialize()
        self.assertEqual(self.state(request_id), ("ready", 0, None))
        self.verify(request_id).raise_for_status()

    def test_public_registration_isolated_accounts_and_existing_phone_recovery(self):
        prior = self.request().raise_for_status().json()["requestId"]
        legacy = self.verify(prior).raise_for_status().json()
        legacy_auth = {"Authorization": f"Bearer {legacy['token']}"}
        profile = {"nickname": "旧版合成档案"}
        self.client.post(f"{PREFIX}/sync", headers=legacy_auth, json={"mutations": [{
            "operationId": str(uuid4()), "kind": "profile", "id": "main", "data": profile, "baseVersion": 0, "deleted": False,
        }]}).raise_for_status()
        with self.app.state.database.write() as connection:
            connection.execute(
                "INSERT INTO wallet_ledger VALUES (?, 'fixture', 'credit', 'paid', '', 7500000)", (legacy["userId"],),
            )
        old_wallet = self.client.post(
            f"{PREFIX}/wallet/preferences", headers=legacy_auth, json={"autoPaidMeals": True},
        ).raise_for_status().json()
        self.assertEqual(old_wallet, {"giftCny": 10, "paidCny": 7.5, "autoPaidMeals": True})

        self.assertEqual(self.request(PUBLIC_PHONE, intent="register").status_code, 403)
        self.app.state.settings = replace(self.settings, allowed_phones=frozenset())
        unknown = self.request(PUBLIC_PHONE, intent="login").raise_for_status().json()["requestId"]
        failure = self.verify(unknown, PUBLIC_PHONE, intent="login")
        self.assertEqual((failure.status_code, failure.json()["code"]), (409, "ACCOUNT_NOT_REGISTERED"))
        with self.app.state.database.connect() as connection:
            self.assertEqual(connection.execute("SELECT count(*) FROM accounts").fetchone()[0], 1)

        self.now += SMS_RESEND_SECONDS
        new_ids = []
        for phone in (PUBLIC_PHONE, PUBLIC_OTHER):
            challenge = self.request(phone, intent="register").raise_for_status().json()["requestId"]
            session = self.verify(challenge, phone, intent="register").raise_for_status().json()
            new_ids.append(session["userId"])
            auth = {"Authorization": f"Bearer {session['token']}"}
            self.assertEqual(self.client.get(f"{PREFIX}/records", headers=auth).raise_for_status().json()["records"], [])
            self.assertEqual(self.client.get(f"{PREFIX}/wallet", headers=auth).raise_for_status().json(),
                             {"giftCny": 10, "paidCny": 0, "autoPaidMeals": False})
            self.client.post(f"{PREFIX}/auth/logout", headers=auth).raise_for_status()
            self.assertEqual(self.client.get(f"{PREFIX}/records", headers=auth).status_code, 401)
        self.assertEqual(len({legacy["userId"], *new_ids}), 3)

        self.now += SMS_RESEND_SECONDS
        for index, phone in enumerate((PUBLIC_PHONE, PUBLIC_OTHER)):
            intent = "login" if index == 0 else None
            challenge = self.request(phone, intent=intent).raise_for_status().json()["requestId"]
            recovered = self.verify(challenge, phone, intent=intent).raise_for_status().json()
            self.assertEqual(recovered["userId"], new_ids[index])

        duplicate = self.request(intent="register").raise_for_status().json()["requestId"]
        self.assertEqual(self.verify(duplicate, intent="register").json()["code"], "ACCOUNT_ALREADY_REGISTERED")
        self.now += SMS_RESEND_SECONDS
        self.client.post(f"{PREFIX}/auth/logout", headers=legacy_auth).raise_for_status()
        for intent in ("login", None):
            retry = self.request(intent=intent).raise_for_status().json()["requestId"]
            recovered = self.verify(retry, intent=intent).raise_for_status().json()
            self.assertEqual(recovered["userId"], legacy["userId"])
            auth = {"Authorization": f"Bearer {recovered['token']}"}
            self.assertEqual(self.client.get(f"{PREFIX}/records", headers=auth).raise_for_status().json()["records"][0]["data"], profile)
            self.assertEqual(self.client.get(f"{PREFIX}/wallet", headers=auth).raise_for_status().json(), old_wallet)
            self.now += SMS_RESEND_SECONDS

    def test_verification_receipt_is_bound_to_original_proof_and_session(self):
        challenge = self.request(intent="register").raise_for_status().json()["requestId"]
        kwargs = {"intent": "register", "retry_key": RETRY_KEY}
        verified = self.verify(challenge, **kwargs).raise_for_status()
        self.assertEqual(verified.headers["cache-control"], "no-store")
        session = verified.json()
        self.assertEqual(self.verify(challenge, **kwargs).raise_for_status().json(), session)
        self.assertEqual(self.verify(challenge, intent="register", retry_key="b2" * 32).status_code, 400)
        self.assertEqual(self.verify(challenge, code="000000", **kwargs).status_code, 400)
        self.assertEqual(self.verify(challenge, intent="register").status_code, 400)
        self.assertEqual(self.verify(challenge, OTHER, **kwargs).status_code, 400)
        self.sdk.check_sms_verify_code_with_options.assert_called_once()
        with self.app.state.database.connect() as connection:
            self.assertEqual(connection.execute("SELECT count(*) FROM accounts").fetchone()[0], 1)
            self.assertEqual(connection.execute("SELECT count(*) FROM sessions").fetchone()[0], 1)
            stored = connection.execute(
                "SELECT receipt_nonce FROM sms_challenge_flows WHERE challenge_id = ?", (challenge,),
            ).fetchone()[0]
            self.assertNotEqual(stored, session["token"])
        self.assertEqual(self.state(challenge), ("used", 1, None))
        self.client.post(f"{PREFIX}/auth/logout", headers={"Authorization": f"Bearer {session['token']}"}).raise_for_status()
        self.assertEqual(self.verify(challenge, **kwargs).status_code, 400)

        self.now += SMS_RESEND_SECONDS
        fresh = self.request(intent="login").raise_for_status().json()["requestId"]
        self.verify(fresh, intent="login", retry_key=RETRY_KEY).raise_for_status()
        self.now += SMS_TTL
        self.assertEqual(self.verify(fresh, intent="login", retry_key=RETRY_KEY).status_code, 400)

    def test_same_challenge_in_progress_can_retry_without_sending_another_check(self):
        challenge = self.request(intent="register").raise_for_status().json()["requestId"]
        started, release = Event(), Event()

        def check(*_args):
            started.set()
            self.assertTrue(release.wait(5))
            return check_response(request_id=challenge)

        self.sdk.check_sms_verify_code_with_options.side_effect = check
        kwargs = {"intent": "register", "retry_key": RETRY_KEY}
        with ThreadPoolExecutor(max_workers=2) as workers:
            first = workers.submit(self.verify, challenge, **kwargs)
            try:
                self.assertTrue(started.wait(5))
                in_progress = self.verify(challenge, **kwargs)
                self.assertEqual((in_progress.status_code, in_progress.json()["code"]), (409, "SMS_VERIFICATION_IN_PROGRESS"))
                self.assertTrue(in_progress.json()["retryable"])
            finally:
                release.set()
            original = first.result(5).raise_for_status().json()
            self.assertEqual(self.verify(challenge, **kwargs).raise_for_status().json(), original)
        self.sdk.check_sms_verify_code_with_options.assert_called_once()

    def test_new_send_invalidates_an_earlier_intent_even_during_verification(self):
        older = self.request(intent="register").raise_for_status().json()["requestId"]
        started, release = Event(), Event()

        def check(data, _options):
            started.set()
            self.assertTrue(release.wait(5))
            return check_response(request_id=data.out_id)

        self.sdk.check_sms_verify_code_with_options.side_effect = check
        with ThreadPoolExecutor(max_workers=2) as workers:
            pending = workers.submit(self.verify, older, intent="register")
            try:
                self.assertTrue(started.wait(5))
                self.assertEqual(self.request(intent="login").status_code, 429)
                self.assertEqual(self.state(older)[0], "verifying")
                self.now += SMS_RESEND_SECONDS
                latest = self.request(intent="login").raise_for_status().json()["requestId"]
                self.assertEqual(self.state(older)[0], "superseded")
            finally:
                release.set()
            stale = pending.result(5)
            self.assertEqual((stale.status_code, stale.json()["code"]), (400, "INVALID_SMS_CODE"))

        self.assertEqual(self.verify(older, intent="register").status_code, 400)
        self.sdk.check_sms_verify_code_with_options.assert_called_once()
        login = self.verify(latest, intent="login")
        self.assertEqual((login.status_code, login.json()["code"]), (409, "ACCOUNT_NOT_REGISTERED"))
        with self.app.state.database.connect() as connection:
            self.assertEqual(connection.execute("SELECT count(*) FROM accounts").fetchone()[0], 0)
            self.assertEqual(connection.execute("SELECT count(*) FROM sessions").fetchone()[0], 0)

    def test_failed_resend_requires_fresh_code_and_uses_shared_cooldown(self):
        older = self.request().raise_for_status().json()["requestId"]
        self.now += SMS_RESEND_SECONDS
        send = self.sdk.send_sms_verify_code_with_options
        send.return_value = send_response("LIMIT_CONTROL", False)
        failed = self.request(intent="register")
        self.assertEqual((failed.status_code, failed.json()["code"]), (503, "SMS_SEND_FAILED"))
        self.assertEqual(self.state(older)[0], "superseded")
        self.assertEqual(self.verify(older).status_code, 400)
        self.sdk.check_sms_verify_code_with_options.assert_not_called()
        self.assertEqual(self.request().status_code, 429)

        self.now += SMS_RESEND_SECONDS
        send.return_value = send_response()
        latest = self.request(intent="register").raise_for_status().json()["requestId"]
        self.verify(latest, intent="register").raise_for_status()


if __name__ == "__main__":
    unittest.main()
