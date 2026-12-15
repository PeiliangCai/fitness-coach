import json
import unittest
from contextlib import ExitStack
from copy import deepcopy
from dataclasses import replace
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

from fastapi.testclient import TestClient

from fitness_server.app import create_app
from fitness_server.settings import Settings

from test_service import PREFIX, change, login


def exercise(id="bench", **fields):
    return {
        "id": id, "name": "杠铃卧推", "sets": 3, "repsMin": 8, "repsMax": 12,
        "weightKg": 32.5, "restSeconds": 90, "progression": "保持动作稳定", **fields,
    }


def template():
    return {"name": "力量模板", "days": [
        {"type": "train", "title": "胸和三头", "exercises": [exercise(), exercise("pushdown", name="绳索下压")]},
        {"type": "rest", "title": "休息", "exercises": []},
        {"type": "train", "title": "臀腿", "exercises": [], "course": {"sections": [
            {"id": "warmup", "title": "热身", "steps": [
                {"id": "dynamic", "kind": "duration", "seconds": 30, "side": "left", "name": "动态热身"},
                {"id": "walk", "kind": "open", "name": "自由走动", "weightKg": None},
            ]},
            {"id": "squat", "title": "深蹲", "steps": [
                {"id": "squat-left", "kind": "reps", "name": "单侧深蹲", "reps": 8,
                 "side": "left", "catalogId": "squat", "weightKg": 12.5},
                {"id": "short-rest", "kind": "rest", "seconds": 45},
                {"id": "squat-right", "kind": "reps", "name": "单侧深蹲", "reps": 8, "side": "right", "weightKg": 12.5},
            ]},
        ]}},
    ], "repeatCount": 6}


def edit(*operations):
    return {"status": "edit", "reply": "已按你指定的项目调整。", "operations": list(operations)}


def update(target, **fields):
    return {"op": "change", "targets": [target], "fields": fields}


class PlanRevisionTest(unittest.TestCase):
    def setUp(self):
        scope = ExitStack()
        self.addCleanup(scope.close)
        folder = Path(scope.enter_context(TemporaryDirectory()))
        app = create_app(Settings("test", folder / "revision.sqlite3"), coaching_diagnostics_path=folder / "coach.log")
        self.client = scope.enter_context(TestClient(app, client=("127.0.0.1", 5040)))
        self.auth, _, _ = login(self.client, "+8619800000001")
        change(self.client, self.auth, "profile", "main", {"aiConsent": True, "goal": "profile-only-data"})
        self.coach = app.state.coaching
        self.complete = self.coach.complete

    def task(self, source, feedback="调整这份训练计划", **extra):
        return {
            "taskId": uuid4().hex, "kind": "plan", "tier": "basic",
            "input": {"sourceTemplate": source, "feedback": feedback, **extra},
        }

    def tasks(self, task):
        return self.client.post(f"{PREFIX}/ai/tasks", json=task, headers=self.auth)

    def wallet(self):
        return self.client.get(f"{PREFIX}/wallet", headers=self.auth).raise_for_status().json()

    def model_result(self, result):
        return patch.object(self.coach, "complete", side_effect=lambda *args: replace(
            self.complete(*args), content=json.dumps(result, ensure_ascii=False),
        ))

    def test_partial_changes_preserve_large_mixed_plan_and_replay(self):
        source = template()
        for i in range(12):
            source["days"][0]["exercises"].append(exercise(f"large-{i}", progression="保持幅度" * 480))
        self.assertGreater(len(json.dumps(source, ensure_ascii=False).encode()), 65_536)
        existing = {**source, "startDate": "2026-12-11", "scheduledDate": "2026-12-19", "cursor": 8, "active": True}
        change(self.client, self.auth, "plan", "existing-plan", existing)
        data = self.task(source, "卧推改成 37.5 公斤，左侧深蹲前的多余热身保持原样，45 秒休息改成 60 秒。")
        before = self.wallet()
        proposal = edit(update("D1.E1", weightKg=37.5), update("D3.S2.T2", seconds=60))
        with self.model_result(proposal) as model:
            reply = self.tasks(data).raise_for_status().json()
            self.assertEqual(reply, self.tasks({**data, "lookupOnly": True}).raise_for_status().json())
            self.assertEqual(reply, self.tasks(data).raise_for_status().json())
            self.assertEqual(model.call_count, 1)
            transmitted = model.call_args.args[1]
            user_payload = json.loads(transmitted[1]["content"])
            sent = json.dumps(user_payload, ensure_ascii=False)
            for omitted in ("squat-left", "startDate", "profile-only-data", "scheduledDate", "course"):
                self.assertNotIn(omitted, sent)
            self.assertLess(len(sent.encode()), len(json.dumps(source, ensure_ascii=False).encode()) // 2)
            outline = user_payload["planIndex"]["days"][2]["sections"][1]
            self.assertEqual(outline["stepRows"][0], ["D3.S2.T1", "reps", "单侧深蹲", 8, 12.5, "left"])
        expected = deepcopy(source)
        expected["days"][0]["exercises"][0]["weightKg"] = 37.5
        expected["days"][2]["course"]["sections"][1]["steps"][1]["seconds"] = 60
        self.assertEqual(reply["output"]["plan"], expected)
        self.assertGreater(reply["costCny"], 0)
        self.assertAlmostEqual(before["giftCny"] - reply["wallet"]["giftCny"], reply["costCny"])
        bad_replay = self.tasks({**data, "input": {**data["input"], "feedback": "改为其他重量"}})
        self.assertEqual((bad_replay.status_code, bad_replay.json()["code"]), (409, "AI_TASK_MISMATCH"))
        second_data = self.task(reply["output"]["plan"], "循环改成 3 轮")
        second = self.tasks(second_data).raise_for_status().json()
        self.assertEqual(second["output"]["plan"], {**expected, "repeatCount": 3})
        records = self.client.get(f"{PREFIX}/records", headers=self.auth).raise_for_status().json()
        self.assertEqual([item["data"] for item in records["records"] if item["kind"] == "plan"], [existing])

    def test_insert_remove_and_convert_follow_original_positions(self):
        source = template()
        data = self.task(source)
        proposal = edit(
            {"op": "remove", "targets": ["D3.S1.T2"]},
            {"op": "insert", "after": "D1.E1", "items": [{
                "kind": "exercise", "name": "哑铃飞鸟", "sets": 2, "repsMin": 12, "repsMax": 12,
                "weightKg": 5, "restSeconds": 60,
            }]},
            {"op": "insert", "after": "D3.S2.T1", "items": [
                {"kind": "duration", "name": "左侧保持", "side": "left", "seconds": 15, "weightKg": 2.5},
                {"kind": "rest", "seconds": 30},
            ]},
            update("D3.S2.T1", name="左侧箱式深蹲", kind="duration", seconds=20),
            update("D3.S2.T3", reps=10),
        )
        with self.model_result(proposal):
            result = self.tasks(data).raise_for_status().json()
        revised = result["output"]["plan"]["days"]
        self.assertEqual([e["name"] for e in revised[0]["exercises"]], ["杠铃卧推", "哑铃飞鸟", "绳索下压"])
        warmup, squat = revised[2]["course"]["sections"]
        self.assertEqual(warmup["steps"], source["days"][2]["course"]["sections"][0]["steps"][:1])
        self.assertEqual(squat["steps"][0], {
            "id": "squat-left", "kind": "duration", "name": "左侧箱式深蹲", "seconds": 20,
            "side": "left", "weightKg": 12.5,
        })
        self.assertEqual([step["seconds"] for step in squat["steps"][:-1]], [20, 15, 30, 45])
        self.assertEqual(squat["steps"][-1], {"id": "squat-right", "kind": "reps", "name": "单侧深蹲", "reps": 10,
                                             "side": "right", "weightKg": 12.5})
        self.assertEqual(len({step["id"] for step in squat["steps"]}), 5)

    def test_schedule_moves_and_rest_days_keep_original_content_and_identifiers(self):
        source = template()
        source["days"].append(deepcopy(source["days"][1]))
        data = self.task(source, "换肩和腿的顺序，增加休息，调整卧推位置")
        proposal = edit(
            {"op": "remove", "targets": ["D4"]},
            {"op": "swap", "targets": ["D1", "D3"]},
            {"op": "insert", "after": "D3", "items": [{"kind": "rest_day", "title": "额外恢复"}]},
            {"op": "move", "target": "D2", "relativeTo": "D1", "placement": "after"},
            {"op": "move", "target": "D1.E2", "relativeTo": "D1.E1", "placement": "before"},
            {"op": "move", "target": "D3.S2.T3", "relativeTo": "D3.S2.T1", "placement": "before"},
        )
        with self.model_result(proposal):
            changed = self.tasks(data).raise_for_status().json()["output"]["plan"]
        expected = deepcopy(source)
        upper, rest, lower, _ = expected["days"]
        upper["exercises"].reverse()
        steps = lower["course"]["sections"][1]["steps"]
        steps.insert(0, steps.pop())
        expected["days"] = [lower, {"title": "额外恢复", "type": "rest", "exercises": []}, upper, rest]
        self.assertEqual(changed, expected)

    def test_rejects_whole_plan_output_bad_targets_and_invalid_final_result(self):
        before = self.wallet()
        invalid_results = [
            {"plan": template(), "rationale": "整体替换"},
            edit(update("D1.E1", weightKg=40), update("D90.E1", weightKg=90)),
            edit(update("D1.E1", weightKg=40), update("D1.E1", weightKg=90)),
            edit(update("D3.S2.T2", seconds=1000)),
            edit(update("D3.S2.T1", kind="duration")),
            edit(update("D1.E1", repsMin=30)),
            edit({"op": "remove", "targets": ["D1"]}),
            edit({"op": "remove", "targets": ["D1.E1", "D1.E2"]}),
            edit({"op": "insert", "after": "D3.S2", "items": [{"kind": "rest", "name": "带名称的休息", "seconds": 30}]}),
            edit({"op": "swap", "targets": ["D3.S1.T1", "D3.S2.T2"]}),
            edit({"op": "move", "target": "D1.E1", "relativeTo": "D3", "placement": "before"}),
            edit({"op": "insert", "after": "D3.S1", "items": [{"kind": "rest_day"}]}),
        ]
        for payload in invalid_results:
            with self.subTest(payload=payload), self.model_result(payload) as model:
                data = self.task(template())
                response = self.tasks(data)
                self.assertEqual((response.status_code, response.json()["code"]), (502, "AI_OUTPUT_INVALID"))
                self.assertEqual(self.tasks({**data, "lookupOnly": True}).json(), response.json())
                self.assertEqual(self.wallet(), before)
                self.assertEqual(model.call_count, 1)

    def test_scope_consent_and_paid_clarification(self):
        source = template()
        before = self.wallet()
        with patch.object(self.coach, "complete", wraps=self.complete) as model:
            out_of_scope = self.tasks(self.task(source, "写一首诗")).raise_for_status().json()
            self.assertEqual(out_of_scope["costCny"], 0)
            self.assertNotIn("plan", out_of_scope["output"])
            self.assertEqual(model.call_count, 0)
        with self.model_result({"status": "reply", "reply": "左右两侧都要调整吗？", "options": ["只改左侧", "两侧都改"]}) as model:
            task = self.task(source, "深蹲可以再加重一点吗？")
            result = self.tasks(task).raise_for_status().json()
            self.assertEqual(result["output"]["options"], ["只改左侧", "两侧都改"])
            self.assertGreater(result["costCny"], 0)
            self.assertEqual(result, self.tasks(task).raise_for_status().json())
            self.assertEqual(model.call_count, 1)
        self.assertAlmostEqual(self.wallet()["giftCny"], before["giftCny"] - result["costCny"])
        with self.model_result(edit(update("plan", repeatCount=6))):
            same = self.tasks(self.task(source)).raise_for_status().json()
            self.assertEqual(same["costCny"], 0)
            self.assertNotIn("plan", same["output"])
        source.pop("repeatCount")
        with self.model_result(edit(update("plan", repeatCount=1))):
            same = self.tasks(self.task(source, "循环改成 1 轮")).raise_for_status().json()
            self.assertEqual(same["costCny"], 0)
            self.assertNotIn("plan", same["output"])
        change(self.client, self.auth, "profile", "main", {"aiConsent": False}, 1)
        self.assertEqual(self.tasks(self.task(source)).status_code, 403)

    def test_rejects_size_limits_and_invalid_input_before_provider(self):
        source = template()
        oversized = template()
        oversized["days"][2]["course"]["sections"][0]["steps"] += [
            {"id": f"long-{i}", "name": "动作" * 70, "kind": "reps", "reps": 10} for i in range(200)
        ]
        with patch.object(self.coach, "complete", wraps=self.complete) as model:
            for data in (self.task(oversized), self.task(source, history=[{"role": "user", "content": "长" * 340_000}])):
                result = self.tasks(data)
                self.assertEqual((result.status_code, result.json()["code"]), (422, "PLAN_REVISION_TOO_LARGE"))
            for data in (self.task(source, draft=source), self.task({**source, "days": source["days"][1:2]})):
                result = self.tasks(data)
                self.assertEqual((result.status_code, result.json()["code"]), (422, "INVALID_AI_INPUT"))
            model.assert_not_called()


if __name__ == "__main__":
    unittest.main()
