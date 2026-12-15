import json
import os
import sqlite3
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, closing
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Event

from fastapi.testclient import TestClient

from fitness_server.app import create_app
from fitness_server.coaching.providers import LocalCoach
from fitness_server.reconcile import pending_tasks, resolve_task
from fitness_server.records.reset_activity import preview_reset, reset_activity
from fitness_server.settings import Settings

from test_service import PREFIX, login


@unittest.skipUnless(os.name == "posix", "POSIX backup file permissions")
class ActivityResetTest(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        folder = Path(stack.enter_context(TemporaryDirectory()))
        self.path = folder / "activity.sqlite3"
        self.backup = folder / "before.sqlite3"
        self.app = create_app(Settings("test", self.path))
        self.client = stack.enter_context(TestClient(self.app, client=("127.0.0.1", 5040)))
        self.db = self.app.state.database
        self.auth, self.user_id, _ = login(self.client, "+8619800000001")

    def send(self, *mutations, generation=None):
        payload = {"mutations": mutations}
        if generation is not None:
            payload["resetGeneration"] = generation
        return self.client.post(f"{PREFIX}/sync", headers=self.auth, json=payload).raise_for_status().json()

    def snapshot(self, auth=None):
        return self.client.get(f"{PREFIX}/records?includeCoach=true", headers=auth or self.auth).raise_for_status().json()

    def reset(self, **options):
        return reset_activity(self.path, "test", "test-reset", self.backup, **options)

    def task(self, task_id, kind="nutrition", input_data=None, **extra):
        return self.client.post(f"{PREFIX}/ai/tasks", headers=self.auth, json={
            "taskId": task_id, "kind": kind, "tier": "basic", "input": input_data or {"goal": "增肌"}, **extra,
        })

    def test_backup_and_reset_preserve_other_data_and_fence_old_devices(self):
        guest, _, _ = login(self.client, "+8619800000002")
        body = {"heightCm": 173, "nickname": "记录测试", "aiConsent": True, "reminderTime": "09:00"}
        plan = {"name": "测试计划", "days": [{"title": "休息日", "type": "rest", "exercises": []}]}
        profile = mutation("profile", "main", {**body, "nutritionTarget": {"ranges": {"kcal": [1400, 1600]}}})
        original_plan = mutation("plan", "plan", plan)
        preferences = {"goal": "增肌", "equipment": "哑铃"}
        note = message("plan-note", content="避开周二。", planIntake={"id": "first-round", "field": "note"})
        self.send(profile, original_plan,
                  mutation("measurement", "weight", {"weightKg": 70, "date": "2026-01-01"}),
                  mutation("workout", "workout", {"status": "complete", "date": "2026-01-01"}),
                  mutation("meal", "meal", {"rows": [{"food": "米饭"}]}),
                  mutation("coach", "draft-test", {"type": "draft", "draft": {"id": "test", "proposal": {"plan": plan}}}),
                  message("draft-reply", draftId="test", content="训练草案已准备好。"),
                  message("pending-chat", request={"kind": "chat", "input": {"history": [{"content": "旧草案"}]}}),
                  message("ordinary-chat"),
                  note,
                  mutation("coach", "settings-device", {"type": "settings", "settings": {
                      "stage": "reviewReady", "workout": {"id": "workout"}, "preferences": preferences,
                  }}), mutation("coach", "training-ability", {"type": "trainingAbility", "ability": {"level": "beginner"}}))
        share = self.client.post(f"{PREFIX}/shares", headers=self.auth, json={"planId": "plan"}).raise_for_status().json()["code"]
        self.assertEqual(self.task("nutrition-1").status_code, 200)
        input_data = {"message": "训练前如何热身？"}
        chat = self.task("chat-1", "chat", input_data).raise_for_status().json()
        before = self.snapshot()
        ledger = self.client.get(f"{PREFIX}/wallet", headers=self.auth).raise_for_status().json()

        preview = preview_reset(self.path, "test", "test-reset")
        self.assertEqual(preview["accountCount"], 2)
        self.assertEqual(preview["records"], {"plan": 1, "workout": 1, "run": 0, "meal": 1, "profileNutritionTarget": 1,
                                              "coachDraft": 1, "coachMessage": 3, "coachSettings": 1})
        self.assertEqual((preview["revokedShares"], preview["retiredAiTasks"], preview["scrubbedSyncResults"]), (1, 1, 9))
        self.assertEqual(self.snapshot(), before)

        report = self.reset(expected_accounts=2)
        after = self.snapshot()
        self.assertEqual((after["resetGeneration"], after["resetCutoff"]), (1, report["resetCutoff"]))
        self.assertEqual(self.snapshot(guest)["resetGeneration"], 1)
        rows = {row["id"]: row for row in after["records"]}
        for record_id in ("plan", "workout", "meal", "draft-test"):
            self.assertEqual((rows[record_id]["deleted"], rows[record_id]["data"], rows[record_id]["version"]), (True, None, 2))
        self.assertEqual((rows["main"]["data"], rows["main"]["version"]), (body, 2))
        self.assertEqual(rows["weight"]["data"]["weightKg"], 70)
        self.assertEqual(rows["message-draft-reply"]["data"]["message"], {
            "id": "draft-reply", "role": "user", "content": "训练草案已准备好。", "omitFromHistory": True,
        })
        self.assertNotIn("request", rows["message-pending-chat"]["data"]["message"])
        self.assertEqual(rows["message-ordinary-chat"]["version"], 1)
        self.assertEqual(rows["message-plan-note"]["data"]["message"], {
            "id": "plan-note", "role": "user", "content": "避开周二。", "omitFromHistory": True,
        })
        self.assertEqual(rows["training-ability"]["data"]["ability"], {"level": "beginner"})
        self.assertEqual(rows["settings-device"]["data"]["settings"], {"stage": "open", "preferences": preferences})

        with closing(sqlite3.connect(self.backup)) as connection:
            self.assertEqual(connection.execute("PRAGMA quick_check").fetchone()[0], "ok")
            self.assertEqual(connection.execute("SELECT count(*) FROM account_activity_resets").fetchone()[0], 0)
            self.assertEqual(json.loads(connection.execute("SELECT data FROM records WHERE id = 'main'").fetchone()[0]), profile["data"])
            self.assertEqual(connection.execute("SELECT code FROM shares").fetchone()[0], share)
        self.assertEqual(self.backup.stat().st_mode & 0o777, 0o600)
        self.assertEqual(self.client.get(f"{PREFIX}/shares/{share}", headers=guest).status_code, 404)
        self.assertEqual(self.client.get(f"{PREFIX}/wallet", headers=self.auth).json(), ledger)
        self.assertEqual(self.task("chat-1", "chat", input_data).raise_for_status().json(), chat)
        self.assertEqual(self.task("nutrition-1", resetGeneration=1, lookupOnly=True).json()["code"], "AI_DATA_RESET")
        self.assertEqual(self.task("nutrition-2").json()["code"], "AI_DATA_RESET")
        self.assertEqual(self.task("nutrition-2", resetGeneration=1).status_code, 200)

        local_only = mutation("plan", "unsynced", plan)
        mixed = self.send(local_only, original_plan, profile, mutation("measurement", "later-weight", {"weightKg": 68}), generation=0)
        self.assertEqual([result["status"] for result in mixed["results"]], ["reset", "reset", "reset", "applied"])
        self.assertEqual(mixed["results"][0]["record"], {"kind": "plan", "id": "unsynced", "data": None, "version": 0, "deleted": True})
        self.assertEqual(mixed["results"][1]["record"], rows["plan"])
        self.assertEqual(mixed["results"][2]["record"], rows["main"])
        result = self.send(mutation("plan", "plan", plan, 2, "legacy"), mutation("profile", "main", {**body, "heightCm": 175}, 2))
        self.assertEqual([item["status"] for item in result["results"]], ["conflict", "applied"])
        self.assertEqual(self.send(local_only, original_plan, generation=1)["results"][0]["status"], "reset")
        self.assertEqual(self.send(original_plan, generation=1)["results"][0]["record"], rows["plan"])
        stale_note = {**note, "operationId": "delayed-plan-note", "baseVersion": 2}
        self.assertEqual(self.send(stale_note, generation=0)["results"][0]["record"], rows["message-plan-note"])
        self.assertEqual(self.send(mutation("plan", "new-plan", plan), generation=1)["results"][0]["status"], "applied")
        self.assertTrue(self.reset()["alreadyApplied"])
        self.assertEqual(self.snapshot()["resetGeneration"], 1)
        new_account, _, _ = login(self.client, "+8619800000003")
        self.assertEqual(self.snapshot(new_account), {"records": [], "resetGeneration": 0, "resetCutoff": None})

    def test_requires_migration_mode_account_scope_and_a_new_backup(self):
        with self.db.write() as connection:
            connection.execute("DROP TABLE account_activity_resets")
        self.assertFalse(preview_reset(self.path, "test", "test-reset")["schemaReady"])
        with self.assertRaises(ValueError):
            self.reset()
        self.assertFalse(self.backup.exists())
        self.db.initialize()
        with self.assertRaises(ValueError):
            preview_reset(self.path, "production", "test-reset")
        with self.assertRaises(ValueError):
            self.reset(expected_accounts=2)
        self.assertFalse(self.backup.exists())
        self.backup.write_bytes(b"existing")
        with self.assertRaises(FileExistsError):
            self.reset()
        self.assertEqual(self.backup.read_bytes(), b"existing")
        self.assertEqual(self.snapshot()["resetGeneration"], 0)

    def test_ai_task_finishing_after_reset_keeps_charge_and_cannot_replay(self):
        self.send(mutation("profile", "main", {"aiConsent": True}))
        coach = LocalCoach()
        complete = coach.complete
        entered, release = Event(), Event()

        def slow_response(*args):
            entered.set()
            if not release.wait(5):
                raise RuntimeError("fixture timed out")
            return complete(*args)

        coach.complete = slow_response
        self.app.state.coaching = coach
        with ThreadPoolExecutor(max_workers=1) as pool:
            request = pool.submit(self.task, "in-flight")
            try:
                self.assertTrue(entered.wait(5))
                self.assertEqual(self.reset()["retiredAiTasks"], 1)
            finally:
                release.set()
            response = request.result(timeout=5)
        self.assertEqual((response.status_code, response.json()["code"]), (409, "AI_DATA_RESET"))
        self.assertEqual(self.task("in-flight", lookupOnly=True, resetGeneration=1).json()["code"], "AI_DATA_RESET")
        with self.db.connect() as connection:
            task = connection.execute("SELECT state, output, cost FROM ai_tasks WHERE task_id = 'in-flight'").fetchone()
            self.assertEqual(tuple(task[:2]), ("completed", None))
            charge = connection.execute("SELECT amount FROM wallet_ledger WHERE reference = 'in-flight'").fetchone()[0]
            self.assertEqual(charge, -task["cost"])

    def test_reset_preserves_reconciliation_of_pending_validated_output(self):
        self.send(mutation("profile", "main", {"aiConsent": True}))
        coach = LocalCoach()
        complete = coach.complete
        coach.complete = lambda *args: replace(complete(*args), usage={})
        self.app.state.coaching = coach
        response = self.task("pending-metering")
        self.assertEqual(response.json()["code"], "AI_USAGE_PENDING")
        self.assertEqual(self.reset()["removedAiOutputs"], 1)
        self.assertTrue(pending_tasks(self.db)[0]["has_output"])
        settled = resolve_task(self.db, self.user_id, "pending-metering", "fixture-invoice", 100)
        self.assertEqual(settled["state"], "completed")
        with self.db.connect() as connection:
            self.assertIsNone(connection.execute("SELECT output FROM ai_tasks WHERE task_id = 'pending-metering'").fetchone()[0])


def mutation(kind, record_id, data, version=0, operation_id=None):
    return {"operationId": operation_id or f"{kind}-{record_id}-{version}", "kind": kind, "id": record_id,
            "data": data, "baseVersion": version, "deleted": False}


def message(record_id, **fields):
    return mutation("coach", "message-" + record_id, {"type": "message", "message": {
        "id": record_id, "role": "user", "content": "消息正文", **fields,
    }})
