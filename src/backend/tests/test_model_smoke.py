import io
import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager, redirect_stdout
from decimal import Decimal
from pathlib import Path
from tempfile import TemporaryDirectory, TemporaryFile
from threading import Event
from unittest.mock import Mock

from fastapi.testclient import TestClient

from fitness_server.api.errors import ApiError
from fitness_server.app import create_app
from fitness_server.coaching.providers import Agicto, LocalCoach, Price
from fitness_server.coaching.smoke import BudgetedCoach, SmokeFailure, SmokeSession, StageNeedsReview
from fitness_server.settings import Settings


class LiveModelSmokeTest(unittest.TestCase):
    @contextmanager
    def smoke(self, database, budget, *, resume=False):
        app = create_app(Settings("test", database), live_qa_provider=budget)
        with TestClient(app, client=("127.0.0.1", 5030)) as client, redirect_stdout(io.StringIO()) as output:
            smoke = SmokeSession(client, app.state.database, budget, "local")
            smoke.bootstrap(resume=resume)
            yield smoke, output

    def test_failed_attempt_keeps_budget_after_restart(self):
        provider = LocalCoach()
        model = provider.models["basic"]
        messages = [{"role": "user", "content": "合成测试"}]
        limit = provider.prices[model].maximum(messages, provider.output_limit)
        provider.complete = Mock(side_effect=ApiError(503, "AI_PROVIDER_UNAVAILABLE", "本机验证", True))
        with TemporaryFile("w+", encoding="utf-8") as audit:
            initial = BudgetedCoach(provider, max_calls=2, max_cost=limit, audit=audit)
            initial.log({"event": "limit", **initial.limits})
            initial.stage = "plan"
            with self.assertRaisesRegex(ApiError, "本机验证"):
                initial.complete(model, messages, "plan", {})
            self.assertEqual(initial.reserved, limit)

            audit.seek(0)
            changed_limits = BudgetedCoach(provider, max_calls=3, max_cost=limit, audit=audit)
            with self.assertRaises(SmokeFailure):
                changed_limits.restore()
            audit.seek(0)
            resumed = BudgetedCoach(provider, max_calls=2, max_cost=limit, audit=audit)
            resumed.restore()
            self.assertEqual(resumed.attempted_cases, {"plan"})
            self.assertEqual((resumed.calls, resumed.reserved), (1, limit))
            with self.assertRaises(ApiError) as blocked:
                resumed.complete(model, messages, "plan", {})
            self.assertEqual(blocked.exception.code, "QA_BUDGET_LIMIT")
            provider.complete.assert_called_once()

    def test_call_limit_rejects_before_contacting_provider(self):
        provider = LocalCoach()
        provider.complete = Mock(wraps=provider.complete)
        budget = BudgetedCoach(provider, max_calls=1, max_cost=1_000_000)
        model = provider.models["basic"]
        messages = [{"role": "user", "content": "合成测试"}]
        budget.complete(model, messages, "plan", {})
        with self.assertRaises(ApiError) as blocked:
            budget.complete(model, messages, "nutrition", {})
        self.assertEqual(blocked.exception.code, "QA_BUDGET_LIMIT")
        provider.complete.assert_called_once()

    def test_live_health_cannot_be_mistaken_for_offline_contract_fixture(self):
        model = "gpt-6-luna"
        provider = Agicto("https://api.agicto.cn/v1", "test-key", {"basic": model}, {model: Price(Decimal("1"), Decimal("2"))}, 8192, "max_tokens")
        budget = BudgetedCoach(provider, max_calls=0, max_cost=0)
        with TemporaryDirectory() as directory:
            path = Path(directory) / "isolated.sqlite3"
            with self.assertRaises(ValueError):
                create_app(Settings("production", path), live_qa_provider=budget)
            app = create_app(Settings("test", path), live_qa_provider=budget)
            with TestClient(app, client=("127.0.0.1", 5030)) as client:
                self.assertEqual(client.get("/api/v1/health").json(), {"status": "ok", "coachMode": "live", "liveModelQa": True})
                self.assertIsNone(app.state.apple_purchases)
                self.assertIsNone(app.state.wechat)
                app.state.coaching = None
                self.assertEqual(client.get("/api/v1/health").json()["coachMode"], "unavailable")

    def test_no_history_plan_runs_with_a_separate_account_and_chinese_prompt(self):
        provider = LocalCoach()
        provider.complete = Mock(wraps=provider.complete)
        budget = BudgetedCoach(provider, max_calls=2, max_cost=1_000_000)
        with TemporaryDirectory() as directory:
            with self.smoke(Path(directory) / "isolated.sqlite3", budget) as (smoke, output):
                smoke.run_cases(("plan_beginner", "plan_beginner_no_history"))
                self.assertIn('"case": "plan_beginner_no_history"', output.getvalue())
                self.assertTrue(any(kind == "workout" for kind, _ in smoke.records()))
        self.assertEqual(budget.calls, 2)
        _, messages, kind, context = provider.complete.call_args.args
        self.assertEqual(kind, "plan")
        self.assertEqual(context["recentWorkouts"], [])
        self.assertEqual(context["recentMeasurements"], [])
        self.assertIsNone(context["activePlan"])
        self.assertIn("每个动作的 weightKg 填 0", messages[0]["content"])
        provider_data = json.loads(messages[1]["content"])
        self.assertEqual(provider_data["已确认的训练能力"], {"当前训练状态": "刚开始训练"})
        self.assertNotIn("beginner", messages[1]["content"])

    def test_confirmed_malatang_sends_preanswers_in_one_estimate(self):
        provider = LocalCoach()
        provider.complete = Mock(wraps=provider.complete)
        budget = BudgetedCoach(provider, max_calls=1, max_cost=1_000_000)
        with TemporaryDirectory() as directory:
            with self.smoke(Path(directory) / "isolated.sqlite3", budget) as (smoke, _):
                smoke.run_cases(("meal_confirmed_malatang",))
        provider.complete.assert_called_once()
        _, messages, kind, context = provider.complete.call_args.args
        self.assertEqual(kind, "meal")
        self.assertNotIn("initialRanges", context["meal"])
        self.assertIn("一次估算整餐", messages[0]["content"])
        provider_meal = json.loads(messages[1]["content"])["meal"]
        self.assertEqual(provider_meal["rows"][0]["note"], "清汤底，只吃料没喝汤")
        self.assertEqual([detail["kind"] for detail in provider_meal["confirmation"]["details"]], ["portion", "ingredients"])
        self.assertIn("400 克", provider_meal["confirmation"]["details"][0]["answer"])

    def test_interrupted_meal_recovers_initial_and_calls_clarification_only(self):
        with TemporaryDirectory() as folder, TemporaryFile("w+", encoding="utf-8") as audit:
            path = Path(folder) / "smoke.sqlite3"
            initial = BudgetedCoach(LocalCoach(), max_calls=5, max_cost=1_000_000, audit=audit)
            initial.log({"event": "limit", **initial.limits})
            with self.smoke(path, initial) as (smoke, _):
                case = next(item for item in smoke.fixture["cases"] if item["id"] == "meal-unknown-portions")
                meal = case["input"]
                smoke.sync(smoke.mutation("meal", meal["mealId"], {**meal, "date": case["asOf"], "status": "pending"}))
                smoke.task("meal", "basic", meal, stage="meal_initial")
            initial_reservation = initial.reserved

            # A legacy audit may contain only the upstream attempt, without a stage label or final case event.
            audit.seek(0)
            events = [json.loads(line) for line in audit]
            audit.seek(0)
            for event in events:
                if event["event"] not in {"case_started", "case_passed"}:
                    event.pop("case", None)
                    audit.write(json.dumps(event) + "\n")
            audit.truncate()
            audit.seek(0)

            provider = LocalCoach()
            provider.complete = Mock(wraps=provider.complete)
            resumed = BudgetedCoach(provider, max_calls=5, max_cost=1_000_000, audit=audit)
            resumed.restore()
            self.assertEqual((resumed.calls, resumed.reserved), (1, initial_reservation))
            with self.smoke(path, resumed, resume=True) as (smoke, output):
                smoke.run_cases(("meal",))
                self.assertIn('"status": "restored"', output.getvalue())
                self.assertEqual(smoke.records()[("meal", meal["mealId"])]["data"]["status"], "estimated")
            self.assertEqual(resumed.calls, 2)
            provider.complete.assert_called_once()
            self.assertTrue(provider.complete.call_args.args[3]["meal"]["answers"])

            audit.seek(0)
            final = BudgetedCoach(provider, max_calls=5, max_cost=1_000_000, audit=audit)
            final.restore()
            with self.smoke(path, final, resume=True) as (smoke, _):
                smoke.run_cases(("meal",))
            provider.complete.assert_called_once()
            self.assertEqual(final.calls, 2)

    def test_attempt_without_completion_remains_unresolved(self):
        with TemporaryDirectory() as folder, TemporaryFile("w+", encoding="utf-8") as audit:
            path = Path(folder) / "smoke.sqlite3"
            provider = LocalCoach()
            provider.complete = Mock(side_effect=ApiError(503, "AI_PROVIDER_UNAVAILABLE", "本机模拟"))
            initial = BudgetedCoach(provider, max_calls=5, max_cost=1_000_000, audit=audit)
            initial.log({"event": "limit", **initial.limits})
            with self.smoke(path, initial) as (smoke, _):
                with self.assertRaises(SmokeFailure):
                    smoke.run_cases(("plan",))

            audit.seek(0)
            provider = LocalCoach()
            provider.complete = Mock(wraps=provider.complete)
            resumed = BudgetedCoach(provider, max_calls=5, max_cost=1_000_000, audit=audit)
            resumed.restore()
            with self.smoke(path, resumed, resume=True) as (smoke, output):
                with self.assertRaisesRegex(SmokeFailure, "待核"):
                    smoke.run_cases(("plan", "nutrition"))
                self.assertIn('"status": "needs_review"', output.getvalue())
            provider.complete.assert_called_once()
            self.assertEqual(provider.complete.call_args.args[2], "nutrition")
            self.assertEqual(resumed.calls, 2)

    def test_pre_send_interruption_can_resume_without_carrying_unused_hold(self):
        with TemporaryDirectory() as folder, TemporaryFile("w+", encoding="utf-8") as audit:
            path = Path(folder) / "smoke.sqlite3"
            initial = BudgetedCoach(LocalCoach(), max_calls=5, max_cost=1_000_000, audit=audit)
            initial.log({"event": "limit", **initial.limits})
            initial.complete = Mock(side_effect=RuntimeError("中断时尚未写入上游尝试"))
            with self.smoke(path, initial) as (smoke, _):
                with self.assertRaisesRegex(StageNeedsReview, "AI_USAGE_PENDING"):
                    smoke.plan()
                self.assertLess(smoke.wallet()["giftCny"], 10)
            self.assertEqual(initial.calls, 0)

            audit.seek(0)
            provider = LocalCoach()
            provider.complete = Mock(wraps=provider.complete)
            resumed = BudgetedCoach(provider, max_calls=5, max_cost=1_000_000, audit=audit)
            resumed.restore()
            with self.smoke(path, resumed, resume=True) as (smoke, _):
                smoke.run_cases(("plan",))
                self.assertEqual(smoke.wallet()["giftCny"], 9.99972)
            self.assertEqual(resumed.calls, 1)
            provider.complete.assert_called_once()

    def test_parallel_attempts_share_one_atomic_budget(self):
        provider = LocalCoach()
        started, finish = Event(), Event()
        original = provider.complete

        def delayed(*args):
            started.set()
            if not finish.wait(5):
                raise RuntimeError("本机模拟超时")
            return original(*args)

        provider.complete = Mock(side_effect=delayed)
        model = provider.models["basic"]
        messages = [{"role": "user", "content": "合成测试"}]
        limit = provider.prices[model].maximum(messages, provider.output_limit)
        with TemporaryFile("w+", encoding="utf-8") as audit, ThreadPoolExecutor(max_workers=2) as threads:
            budget = BudgetedCoach(provider, max_calls=2, max_cost=limit, audit=audit)
            first = threads.submit(budget.complete, model, messages, "plan", {})
            try:
                self.assertTrue(started.wait(5))
                second = threads.submit(budget.complete, model, messages, "nutrition", {})
                with self.assertRaises(ApiError) as blocked:
                    second.result(timeout=5)
                self.assertEqual(blocked.exception.code, "QA_BUDGET_LIMIT")
            finally:
                finish.set()
            first.result(timeout=5)
            audit.seek(0)
            attempts = [event for line in audit if (event := json.loads(line))["event"] == "attempt"]
            self.assertEqual(len(attempts), 1)
            self.assertEqual((budget.calls, budget.reserved), (1, limit))
            provider.complete.assert_called_once()


if __name__ == "__main__":
    unittest.main()
