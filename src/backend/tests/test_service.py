import base64
import json
import re
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from dataclasses import replace
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier, Event
from types import SimpleNamespace
from unittest.mock import Mock, patch
from uuid import uuid4

import httpx
from appstoreserverlibrary.models.Environment import Environment
from appstoreserverlibrary.models.InAppOwnershipType import InAppOwnershipType
from appstoreserverlibrary.models.Type import Type
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi.testclient import TestClient

from fitness_server.app import create_app
from fitness_server.billing.purchases import ApplePurchases
from fitness_server.billing.wechat import WechatPay, WechatProduct
from fitness_server.coaching.providers import Agicto, LocalCoach, Price, UnknownUsage
from fitness_server.reconcile import pending_tasks, resolve_task
from fitness_server.settings import Settings

PREFIX = "/api/v1"


def login(client, phone):
    challenge = client.post(f"{PREFIX}/auth/sms", json={"phone": phone}).json()
    request = {"phone": phone, "requestId": challenge["requestId"], "code": challenge["devCode"]}
    session = client.post(f"{PREFIX}/auth/verify", json=request).json()
    return {"Authorization": f"Bearer {session['token']}"}, session["userId"], request


def change(client, auth, kind, record_id, data, version=0):
    return client.post(f"{PREFIX}/sync", headers=auth, json={"mutations": [{
        "operationId": str(uuid4()), "kind": kind, "id": record_id, "data": data, "baseVersion": version, "deleted": False,
    }]}).json()["results"][0]["record"]


def signed_headers(private_key, key_id, body):
    timestamp = str(int(time.time()))
    nonce = uuid4().hex
    message = f"{timestamp}\n{nonce}\n".encode() + body + b"\n"
    signature = private_key.sign(message, padding.PKCS1v15(), hashes.SHA256())
    return {"Wechatpay-Timestamp": timestamp, "Wechatpay-Nonce": nonce, "Wechatpay-Serial": key_id,
            "Wechatpay-Signature": base64.b64encode(signature).decode()}


class ServiceTest(unittest.TestCase):
    def setUp(self):
        scope = ExitStack()
        self.addCleanup(scope.close)
        folder = scope.enter_context(TemporaryDirectory())
        self.settings = Settings("test", Path(folder) / "contract.sqlite3")
        self.app = create_app(self.settings)
        self.client = scope.enter_context(TestClient(self.app, client=("127.0.0.1", 5040)))
        self.auth, self.owner, self.sms = login(self.client, "+8619800000001")

    def wallet(self, auth=None):
        return self.client.get(f"{PREFIX}/wallet", headers=auth or self.auth).json()

    def task(self, **extra):
        return {"taskId": str(uuid4()), "kind": "nutrition", "tier": "basic", "input": {"goal": "增肌", "mealHabits": "每天三餐"}, **extra}

    def test_two_verified_registration_challenges_can_only_create_one_account(self):
        phone = "+8619800000022"
        payload = {"phone": phone, "intent": "register"}
        challenges = [self.client.post(f"{PREFIX}/auth/sms", json=payload).raise_for_status().json() for _ in range(2)]
        provider_check = self.app.state.sms.verify
        running = Barrier(2, timeout=5)

        def check(*args):
            running.wait()
            return provider_check(*args)

        def register(challenge):
            return self.client.post(f"{PREFIX}/auth/verify", json={
                **payload, "requestId": challenge["requestId"], "code": challenge["devCode"],
            })

        with patch.object(self.app.state.sms, "verify", side_effect=check), ThreadPoolExecutor(max_workers=2) as workers:
            replies = list(workers.map(register, challenges))
        self.assertCountEqual([reply.status_code for reply in replies], (200, 409))
        conflict = next(reply for reply in replies if reply.status_code == 409)
        self.assertEqual(conflict.json()["code"], "ACCOUNT_ALREADY_REGISTERED")
        with self.app.state.database.connect() as connection:
            self.assertEqual(connection.execute("SELECT count(*) FROM accounts WHERE phone = ?", (phone,)).fetchone()[0], 1)
            self.assertEqual(connection.execute(
                "SELECT count(*) FROM sessions JOIN accounts ON accounts.id = sessions.user_id WHERE accounts.phone = ?", (phone,),
            ).fetchone()[0], 1)

    def test_cached_usage_fields_must_match_account_rates(self):
        price = Price(Decimal("4"), Decimal("8"), Decimal("1"))
        usage = {"prompt_tokens": 100, "completion_tokens": 30, "prompt_cache_hit_tokens": 80, "prompt_cache_miss_tokens": 20}
        self.assertEqual(price.cost(usage), 400)
        with self.assertRaises(UnknownUsage):
            price.cost({**usage, "prompt_tokens_details": {"cached_tokens": 20}})
        with self.assertRaises(UnknownUsage):
            Price(Decimal("4"), Decimal("8")).cost(usage)

    def test_same_cache_rate_accepts_reported_input_total_without_cache_split(self):
        price = Price(Decimal("0.7"), Decimal("3.5"), Decimal("0.7"))
        usage = {"prompt_tokens": 1697, "completion_tokens": 4096, "total_tokens": 5793}
        self.assertEqual(price.cost(usage), 15_524)
        with self.assertRaises(UnknownUsage):
            price.cost({**usage, "total_tokens": 5794})
        with self.assertRaises(UnknownUsage):
            Price(Decimal("0.7"), Decimal("3.5"), Decimal("0.5")).cost(usage)

    def test_truncated_completion_preserves_metering_without_charging_wallet(self):
        coach = LocalCoach()
        original = coach.complete
        coach.complete = Mock(side_effect=lambda *args: replace(original(*args), finish_reason="length", http_status=200))
        self.app.state.coaching = coach
        change(self.client, self.auth, "profile", "main", {"aiConsent": True})
        payload = self.task()
        for _ in range(2):
            response = self.client.post(f"{PREFIX}/ai/tasks", headers=self.auth, json=payload)
            self.assertEqual((response.status_code, response.json()["code"]), (502, "AI_OUTPUT_TRUNCATED"))
            self.assertFalse(response.json()["retryable"])
        coach.complete.assert_called_once()
        self.assertEqual(self.wallet()["giftCny"], 10)
        with self.app.state.database.connect() as connection:
            task = connection.execute("SELECT state, usage, cost, output FROM ai_tasks").fetchone()
        self.assertEqual(task["state"], "output_truncated")
        self.assertEqual(task["cost"], 280)
        self.assertIsNone(task["output"])
        self.assertEqual(json.loads(task["usage"])["finishReason"], "length")

    def test_upstream_error_with_usage_keeps_request_for_reconciliation(self):
        model = "gpt-6-luna"
        coach = Agicto("https://api.agicto.cn/v1", "test-key", {"basic": model}, {model: Price(Decimal("1"), Decimal("2"))},
                       8192, "max_tokens", {model: "low"})
        received = []

        def upstream(request):
            body = json.loads(request.content)
            received.append((body["model"], body["max_tokens"], body["reasoning_effort"]))
            return httpx.Response(429, json={
                "id": "local-billing-reference", "model": model, "usage": {"prompt_tokens": 90, "completion_tokens": 12},
            })

        self.app.state.coaching = coach
        change(self.client, self.auth, "profile", "main", {"aiConsent": True})
        payload = self.task()
        client_type = httpx.Client
        with patch("fitness_server.coaching.providers.httpx.Client", side_effect=lambda **options: client_type(transport=httpx.MockTransport(upstream), **options)):
            for _ in range(2):
                response = self.client.post(f"{PREFIX}/ai/tasks", headers=self.auth, json=payload)
                self.assertEqual((response.status_code, response.json()["code"]), (409, "AI_USAGE_PENDING"))
        self.assertEqual(received, [(model, 8192, "low")])
        task = pending_tasks(self.app.state.database)[0]
        usage = json.loads(task["usage"])
        self.assertEqual(task["provider_id"], "local-billing-reference")
        self.assertEqual((usage["httpStatus"], usage["completion_tokens"]), (429, 12))

    def test_training_context_identifies_measured_exercises_only_from_actual_sets(self):
        coach = LocalCoach()
        coach.complete = Mock(wraps=coach.complete)
        self.app.state.coaching = coach
        change(self.client, self.auth, "profile", "main", {"aiConsent": True})
        change(self.client, self.auth, "workout", "training", {"date": "2026-11-30", "exercises": [
            {"name": "杠铃卧推", "planned": {"weightKg": 42.5}, "actualSets": [{"weightKg": 42.5, "reps": 10}]},
            {"name": "哑铃划船", "planned": {"weightKg": 16}, "actualSets": []},
        ]})
        payload = self.task(kind="plan", input={"goal": "增肌", "strength": "哑铃划船 16 kg"})
        self.client.post(f"{PREFIX}/ai/tasks", headers=self.auth, json=payload).raise_for_status()
        context = coach.complete.call_args.args[3]
        self.assertEqual(context["measuredExerciseNames"], ["杠铃卧推"])
        self.assertEqual(context["preferences"]["strength"], "哑铃划船 16 kg")
        self.assertEqual(context["applicationTrainingPrinciple"]["providedBy"], "应用内训练原则")
        self.assertTrue(context["applicationTrainingPrinciple"]["url"].startswith("https://acsm.org/"))

    def test_unknown_clarification_preserves_initial_ranges_only_for_unchanged_food(self):
        initial = {"kcal": [300, 650], "protein": [12, 30], "carbs": [30, 90], "fat": [7, 24]}
        revised = {"kcal": [310, 610], "protein": [15, 25], "carbs": [35, 95], "fat": [6, 20]}
        combined = {"kcal": [300, 650], "protein": [12, 30], "carbs": [30, 95], "fat": [6, 24]}
        questions = [
            {"id": "portion", "prompt": "大小？", "options": ["中碗", "不清楚"]},
            {"id": "oil", "prompt": "油量？", "options": ["少油", "不清楚"]},
        ]

        def meal_reply(*args):
            context = args[3]["meal"]
            content = {
                "ranges": revised if context.get("answers") else initial,
                "questions": [] if context.get("answers") and "initialRanges" not in context else questions,
                "assumptions": [],
            }
            return replace(original(*args), content=json.dumps(content))

        coach = LocalCoach()
        original = coach.complete
        coach.complete = Mock(side_effect=meal_reply)
        self.app.state.coaching = coach
        change(self.client, self.auth, "profile", "main", {"aiConsent": True})
        rows = [{"food": "米饭", "amount": "", "note": "自述份量不确定"}]
        unknown = {"portion": "不清楚", "oil": "不知道"}
        cases = [
            ("all-unknown", rows, unknown, combined),
            ("known-portion", rows, {**unknown, "portion": "中碗"}, revised),
            ("food-edited", [{**rows[0], "amount": "一碗"}], unknown, revised),
        ]
        for meal_id, final_rows, answers, expected in cases:
            with self.subTest(meal_id=meal_id):
                meal = {"mealId": meal_id, "mealType": "午餐", "revision": 1, "rows": rows}
                change(self.client, self.auth, "meal", meal_id, meal)
                first = self.task(kind="meal", input=meal)
                estimate = self.client.post(f"{PREFIX}/ai/tasks", headers=self.auth, json=first).raise_for_status().json()
                self.assertEqual(estimate["output"]["ranges"], initial)
                prepared = {**meal, "revision": 2, "rows": final_rows, "answers": answers}
                change(self.client, self.auth, "meal", meal_id, prepared, 1)
                followup = self.task(kind="meal", input=prepared)
                result = self.client.post(f"{PREFIX}/ai/tasks", headers=self.auth, json=followup).raise_for_status().json()
                self.assertEqual(result["output"]["ranges"], expected)
                self.assertEqual(result["output"]["questions"], [])
                self.assertEqual(self.client.post(f"{PREFIX}/ai/tasks", headers=self.auth, json=followup).json(), result)
        self.assertEqual(coach.complete.call_count, 6)

    def test_concurrent_ai_replay_and_restart(self):
        running, finish = Event(), Event()
        coach = LocalCoach()
        complete = coach.complete

        def delayed(*args):
            running.set()
            if not finish.wait(8):
                raise RuntimeError("local test fixture timed out")
            return complete(*args)

        coach.complete = Mock(side_effect=delayed)
        self.app.state.coaching = coach
        change(self.client, self.auth, "profile", "main", {"aiConsent": True})
        payload = self.task()
        with ThreadPoolExecutor() as threads:
            first = threads.submit(self.client.post, f"{PREFIX}/ai/tasks", headers=self.auth, json=payload)
            try:
                self.assertTrue(running.wait(5))
                second = self.client.post(f"{PREFIX}/ai/tasks", headers=self.auth, json=payload)
                self.assertEqual((second.status_code, second.json()["code"]), (409, "AI_TASK_IN_PROGRESS"))
            finally:
                finish.set()
            result = first.result().json()
        self.assertEqual(coach.complete.call_count, 1)
        self.assertAlmostEqual(result["costCny"] + self.wallet()["giftCny"], 10)
        with TestClient(create_app(self.settings), client=("127.0.0.1", 5041)) as restarted:
            self.assertEqual(restarted.post(f"{PREFIX}/ai/tasks", headers=self.auth, json=payload).json(), result)
            self.assertEqual(restarted.post(f"{PREFIX}/auth/verify", json=self.sms).status_code, 400)

    def test_missing_usage_stays_pending_without_second_call(self):
        coach = LocalCoach()
        original = coach.complete
        coach.complete = Mock(side_effect=lambda *args: replace(original(*args), usage=None))
        self.app.state.coaching = coach
        change(self.client, self.auth, "profile", "main", {"aiConsent": True})
        payload = self.task()
        for _ in range(2):
            response = self.client.post(f"{PREFIX}/ai/tasks", headers=self.auth, json=payload)
            self.assertEqual((response.status_code, response.json()["code"]), (409, "AI_USAGE_PENDING"))
        self.assertEqual(coach.complete.call_count, 1)
        self.assertLess(self.wallet()["giftCny"], 10)
        self.assertTrue(pending_tasks(self.app.state.database)[0]["has_output"])
        resolve_task(self.app.state.database, self.owner, payload["taskId"], "local-billing-fixture", 200)
        result = self.client.post(f"{PREFIX}/ai/tasks", headers=self.auth, json=payload).json()
        self.assertEqual(result["costCny"], 0.0002)
        self.assertEqual(self.wallet()["giftCny"], 9.9998)

    def test_month_grant_and_automatic_meal_uses_preference(self):
        db = self.app.state.database
        with patch("fitness_server.billing.ledger.billing_month", return_value="2026-11"), patch(
            "fitness_server.coaching.routes.billing_month", return_value="2026-11",
        ):
            self.assertEqual(self.wallet()["giftCny"], 10)
            with db.write() as connection:
                connection.execute("INSERT INTO wallet_ledger VALUES (?, 'fixture', 'gift-spent', 'gift', '2026-11', -10000000)", (self.owner,))
                connection.execute("INSERT INTO wallet_ledger VALUES (?, 'fixture', 'paid-deposit', 'paid', '', 1000000)", (self.owner,))
            change(self.client, self.auth, "profile", "main", {"aiConsent": True})
            rows = [{"food": "饮品", "amount": "半瓶", "note": "500 毫升装，无糖，喝了半瓶"}]
            change(self.client, self.auth, "meal", "meal", {"revision": 1, "rows": rows})
            payload = self.task(kind="meal", input={"mealId": "meal", "revision": 1, "mealType": "午餐", "rows": rows})
            self.assertEqual(self.client.post(f"{PREFIX}/ai/tasks", headers=self.auth, json=payload).status_code, 402)
            self.assertEqual(self.wallet()["paidCny"], 1)
            self.client.post(f"{PREFIX}/wallet/preferences", headers=self.auth, json={"autoPaidMeals": True}).raise_for_status()
            response = self.client.post(f"{PREFIX}/ai/tasks", headers=self.auth, json=payload).raise_for_status().json()
            self.assertAlmostEqual(response["wallet"]["paidCny"] + response["costCny"], 1)
        with patch("fitness_server.billing.ledger.billing_month", return_value="2026-12"):
            current = self.wallet()
            self.assertEqual(current["giftCny"], 10)
            self.assertEqual(current["paidCny"], response["wallet"]["paidCny"])

    def test_storekit_account_binding_and_replay(self):
        apple = ApplePurchases("sandbox", "org.example.fitness", None, [], {"credits10": 10_000_000})
        payload = SimpleNamespace(
            appAccountToken=self.owner, environment=Environment.SANDBOX, type=Type.CONSUMABLE,
            inAppOwnershipType=InAppOwnershipType.PURCHASED, quantity=1, revocationDate=None,
            transactionId="2000000000000", productId="credits10",
        )
        apple.verifier.verify_and_decode_signed_transaction = Mock(return_value=payload)
        self.app.state.apple_purchases = apple
        other, _, _ = login(self.client, "+8619900000002")
        data = {"platform": "ios", "signedTransaction": "verified-sdk-fixture"}
        url = f"{PREFIX}/wallet/purchases"
        self.assertEqual(self.client.post(url, headers=other, json=data).status_code, 403)
        first = self.client.post(url, headers=self.auth, json=data).raise_for_status().json()
        self.assertEqual(self.client.post(url, headers=self.auth, json=data).json(), first)
        self.assertEqual(self.client.post(url, headers=other, json=data).status_code, 403)
        self.assertEqual(first["wallet"]["paidCny"], 10)
        payload.revocationDate = 1_800_000_000_000
        payload.transactionId = "2000000000001"
        self.assertEqual(self.client.post(url, headers=self.auth, json={**data, "signedTransaction": "revoked-sdk-fixture"}).status_code, 400)
        self.assertEqual(self.wallet()["paidCny"], 10)

    def test_wechat_signed_order_lookup_and_notify_credit_once(self):
        merchant = rsa.generate_private_key(public_exponent=65_537, key_size=2048)
        platform = rsa.generate_private_key(public_exponent=65_537, key_size=2048)
        api_key = b"w" * 32
        pay = WechatPay("test-wechat-app-id", "1900000109", "AA", merchant, "PUB_KEY_ID_TEST", platform.public_key(),
                        api_key, "https://example.invalid/api/v1/wallet/wechat/notify", {"topup": WechatProduct("额度充值", 1000, 10_000_000)})
        self.app.state.wechat = pay
        other, _, _ = login(self.client, "+8619900000002")
        provider_state = {}

        def upstream(request):
            parameters = dict(re.findall(r'(\w+)="([^"]*)"', request.headers["Authorization"]))
            signed = f"{request.method}\n{request.url.raw_path.decode()}\n{parameters['timestamp']}\n{parameters['nonce_str']}\n".encode() + request.content + b"\n"
            merchant.public_key().verify(base64.b64decode(parameters["signature"]), signed, padding.PKCS1v15(), hashes.SHA256())
            if request.method == "POST":
                sent = json.loads(request.content)
                self.assertEqual(sent["amount"], {"total": 1000, "currency": "CNY"})
                provider_state.update({**sent, "transaction_id": "42000000000000", "trade_type": "APP", "trade_state": "SUCCESS"})
                result = b'{"prepay_id":"wx-local-fixture"}'
            else:
                self.assertEqual(request.url.params["mchid"], pay.merchant_id)
                result = json.dumps(provider_state).encode()
            return httpx.Response(200, content=result, headers=signed_headers(platform, pay.platform_id, result))

        def notification(payment):
            nonce = "123456789012"
            ciphertext = AESGCM(api_key).encrypt(nonce.encode(), json.dumps(payment).encode(), b"transaction")
            body = json.dumps({"event_type": "TRANSACTION.SUCCESS", "resource": {
                "algorithm": "AEAD_AES_256_GCM", "nonce": nonce, "associated_data": "transaction",
                "ciphertext": base64.b64encode(ciphertext).decode(),
            }}).encode()
            return body, signed_headers(platform, pay.platform_id, body)

        client_type = httpx.Client
        with patch("fitness_server.billing.wechat.httpx.Client", side_effect=lambda **options: client_type(transport=httpx.MockTransport(upstream), **options)):
            url = f"{PREFIX}/wallet/wechat/orders"
            data = {"productId": "topup", "requestId": str(uuid4())}
            first = self.client.post(url, headers=self.auth, json=data).raise_for_status().json()
            replay = self.client.post(url, headers=self.auth, json=data).raise_for_status().json()
            self.assertEqual(first["orderId"], replay["orderId"])
            self.assertEqual(replay["payment"]["prepayId"], "wx-local-fixture")
            query_path = f"{url}/{first['orderId']}"
            self.assertEqual(self.client.get(query_path, headers=other).status_code, 404)

            path = f"{PREFIX}/wallet/wechat/notify"
            body, headers = notification({**provider_state, "amount": {"total": 1, "currency": "CNY"}})
            self.assertEqual(self.client.post(path, headers=headers, content=body).status_code, 400)
            body, headers = notification(provider_state)
            self.assertEqual(self.client.post(path, headers=headers, content=body + b" ").status_code, 401)
            self.assertEqual(self.wallet()["paidCny"], 0)
            with ThreadPoolExecutor() as threads:
                response = threads.submit(self.client.post, path, headers=headers, content=body)
                confirmed = self.client.get(query_path, headers=self.auth).raise_for_status().json()
                self.assertEqual(response.result().status_code, 204)
            self.assertEqual(confirmed["status"], "paid")
            self.assertEqual(self.client.post(path, headers=headers, content=body).status_code, 204)
            self.assertEqual(self.wallet()["paidCny"], 10)
            self.assertEqual(self.wallet(other)["paidCny"], 0)


if __name__ == "__main__":
    unittest.main()
