import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from fastapi.testclient import TestClient

from fitness_server.app import create_app
from fitness_server.settings import Settings
from test_service import PREFIX, login

REPORTS = f"{PREFIX}/feedback/reports"


class FeedbackTest(unittest.TestCase):
    def setUp(self):
        scope = ExitStack()
        self.addCleanup(scope.close)
        folder = Path(scope.enter_context(TemporaryDirectory()))
        self.settings = Settings("test", folder / "feedback.sqlite3")
        self.diagnostics = folder / "coaching-errors.log"
        self.app = create_app(self.settings, coaching_diagnostics_path=self.diagnostics)
        self.client = scope.enter_context(TestClient(self.app, client=("127.0.0.1", 5040)))
        self.auth, self.owner, _ = login(self.client, "+8619800000001")

    def payload(self):
        return {"reportId": str(uuid4()), "description": "　保存后仍停在本页。\n ", "context": {
            "page": "meals", "activity": "meal_review", "appVersion": "1.4", "pageVersion": 11,
            "online": True, "errorReferences": ["012345ABCDEF", "ABCD01234567"],
        }}

    def test_retries_are_idempotent_and_receipt_survives_restart(self):
        payload = self.payload()
        with ThreadPoolExecutor(max_workers=2) as callers:
            first = callers.submit(self.client.post, REPORTS, headers=self.auth, json=payload)
            second = self.client.post(REPORTS, headers=self.auth, json=payload)
            first = first.result(timeout=5)
        self.assertEqual((first.status_code, second.status_code), (200, 200))
        receipt = first.json()
        self.assertEqual(second.json(), receipt)
        self.assertEqual(set(receipt), {"reportId", "receivedAt"})
        self.assertEqual(receipt["reportId"], payload["reportId"])
        self.assertRegex(receipt["receivedAt"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$")
        with self.app.state.database.connect() as connection:
            rows = connection.execute("SELECT user_id, description, context FROM feedback_reports").fetchall()
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["user_id"], self.owner)
        self.assertEqual(rows[0]["description"], "保存后仍停在本页。")
        self.assertEqual(json.loads(rows[0]["context"]), payload["context"])

        retry = {**payload, "reportId": payload["reportId"].upper(), "description": "保存后仍停在本页。"}
        with TestClient(create_app(self.settings), client=("127.0.0.1", 5041)) as restarted:
            response = restarted.post(REPORTS, headers=self.auth, json=retry)
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), receipt)

    def test_conflicts_and_cross_account_isolation(self):
        payload = self.payload()
        initial = self.client.post(REPORTS, headers=self.auth, json=payload)
        self.assertEqual(initial.status_code, 200)
        changes = (
            {**payload, "description": "另一份测试报告"},
            {**payload, "context": {**payload["context"], "online": False}},
        )
        for change in changes:
            rejected = self.client.post(REPORTS, headers=self.auth, json=change)
            self.assertEqual((rejected.status_code, rejected.json()["code"]), (409, "FEEDBACK_REPORT_MISMATCH"))
            self.assertNotIn(payload["description"].strip(), rejected.text)

        other_auth, other_owner, _ = login(self.client, "+8619800000002")
        accepted = self.client.post(REPORTS, headers=other_auth, json=changes[0])
        self.assertEqual(accepted.status_code, 200)
        self.assertEqual(set(accepted.json()), {"reportId", "receivedAt"})
        self.assertEqual(self.client.post(REPORTS, headers=self.auth, json=payload).json(), initial.json())
        self.assertEqual(self.client.post(REPORTS, headers=other_auth, json=changes[0]).json(), accepted.json())
        with self.app.state.database.connect() as connection:
            records = connection.execute("SELECT user_id, description FROM feedback_reports ORDER BY number").fetchall()
        self.assertEqual([tuple(record) for record in records], [
            (self.owner, payload["description"].strip()), (other_owner, changes[0]["description"]),
        ])

    def test_validation_redacts_request_keys_and_values(self):
        payload = self.payload()
        private = "synthetic-sensitive-fixture"
        invalid_context = {
            "page": private, "activity": private, "appVersion": private, "pageVersion": -1, "online": "true",
            "errorReferences": ["abcdef123456"], private: "敏感用例资料",
        }
        cases = [
            {**payload, "reportId": private}, {**payload, "description": " "}, {**payload, "description": "字" * 1_001},
            {**payload, private: "敏感用例资料"}, {**payload, "userId": str(uuid4())},
            {**payload, "context": {**payload["context"], "errorReferences": ["012345ABCDEF"] * 6}},
            {**payload, "context": {**payload["context"], "appVersion": "13900000000"}},
            {**payload, "context": {**payload["context"], "pageVersion": True}},
            {**payload, "context": {**payload["context"], "pageVersion": 2_147_483_648}},
            {**payload, "context": {key: value for key, value in payload["context"].items() if key != "online"}},
            *({**payload, "context": {**payload["context"], key: value}} for key, value in invalid_context.items()),
        ]
        with self.assertNoLogs("uvicorn.error", level="WARNING"):
            for index, invalid in enumerate(cases):
                with self.subTest(case=index):
                    response = self.client.post(REPORTS, headers=self.auth, json=invalid)
                    self.assertEqual((response.status_code, response.json()["code"]), (422, "VALIDATION_ERROR"))
                    self.assertNotIn(private, response.text)
                    self.assertNotIn("敏感用例资料", response.text)
        with self.app.state.database.connect() as connection:
            self.assertEqual(connection.execute("SELECT count(*) FROM feedback_reports").fetchone()[0], 0)
        self.assertFalse(self.diagnostics.exists())

    def test_authentication_and_body_limit(self):
        payload = self.payload()
        for headers in ({}, {"Authorization": "Bearer invalid"}):
            response = self.client.post(REPORTS, headers=headers, json=payload)
            self.assertEqual((response.status_code, response.json()["code"]), (401, "UNAUTHORIZED"))
        response = self.client.post(REPORTS, headers=self.auth, content=b"{" + b" " * (16 * 1024))
        self.assertEqual((response.status_code, response.json()["code"]), (413, "FEEDBACK_TOO_LARGE"))
        malformed = self.client.post(REPORTS, headers=self.auth, content=b'{"synthetic invalid json')
        self.assertEqual((malformed.status_code, malformed.json()["code"]), (422, "VALIDATION_ERROR"))
        payload["description"] = "🙂" * 1_000
        payload["context"].update(appVersion=None, pageVersion=None, errorReferences=[], online=False)
        accepted = self.client.post(REPORTS, headers=self.auth, content=json.dumps(payload, ensure_ascii=True).encode())
        self.assertEqual(accepted.status_code, 200)
        with self.app.state.database.connect() as connection:
            self.assertEqual(connection.execute("SELECT count(*) FROM feedback_reports").fetchone()[0], 1)

    def test_reports_do_not_flow_to_sync_ai_logs_or_public_reads(self):
        payload = self.payload()
        with self.assertNoLogs("uvicorn.error", level="WARNING"):
            response = self.client.post(REPORTS, headers=self.auth, json=payload)
        self.assertEqual(response.status_code, 200)
        self.assertFalse(self.diagnostics.exists())
        self.assertEqual(self.client.get(f"{PREFIX}/records?includeCoach=true", headers=self.auth).json(), {
            "records": [], "resetGeneration": 0, "resetCutoff": None,
        })
        self.assertEqual(self.client.get(REPORTS, headers=self.auth).status_code, 405)
        self.assertEqual(self.client.get(f"{REPORTS}/{payload['reportId']}", headers=self.auth).status_code, 404)
        with self.app.state.database.connect() as connection:
            self.assertEqual(connection.execute("SELECT count(*) FROM ai_tasks").fetchone()[0], 0)


if __name__ == "__main__":
    unittest.main()
