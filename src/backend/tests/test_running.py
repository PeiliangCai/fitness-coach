import unittest
from contextlib import ExitStack
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import uuid4

from fastapi.testclient import TestClient

from fitness_server.app import create_app
from fitness_server.settings import Settings
from test_service import PREFIX, login


class RunSyncTest(unittest.TestCase):
    def setUp(self):
        stack = ExitStack()
        self.addCleanup(stack.close)
        db = Path(stack.enter_context(TemporaryDirectory())) / 'runs.sqlite3'
        self.client = stack.enter_context(TestClient(create_app(Settings('test', db)), client=('127.0.0.1', 5050)))
        self.account, _, _ = login(self.client, '+8619800001234')
        self.payload = {
            'date': '2026-12-12', 'startedAt': 1797033600000, 'endedAt': 1797034410000,
            'durationMs': 780000, 'distanceM': 2100, 'gaps': 1,
            'splits': [{'meters': 1000, 'durationMs': 370000}, {'meters': 1000, 'durationMs': 380000},
                       {'meters': 100, 'durationMs': 30000}],
        }

    def send(self, data, version=0):
        return self.client.post(f'{PREFIX}/sync', headers=self.account, json={'mutations': [{
            'operationId': str(uuid4()), 'kind': 'run', 'id': 'session-1', 'baseVersion': version,
            'data': data, 'deleted': data is None,
        }]})

    def records(self, account, query='&includeRuns=true'):
        response = self.client.get(f'{PREFIX}/records?includeCoach=true{query}', headers=account)
        return response.raise_for_status().json()['records']

    def test_summary_sync_is_opt_in_account_specific_and_deletable(self):
        self.assertIs(self.client.get(f'{PREFIX}/records?includeRuns=true', headers=self.account).json()['runSync'], True)
        self.assertNotIn('runSync', self.client.get(f'{PREFIX}/records', headers=self.account).json())
        self.assertEqual(self.send(self.payload).json()['results'][0]['status'], 'applied')
        self.assertEqual(self.records(self.account)[0]['data'], self.payload)
        self.assertEqual(self.records(self.account, ''), [])
        other, _, _ = login(self.client, '+8619800001235')
        self.assertEqual(self.records(other), [])
        self.assertEqual(self.send(None, 1).json()['results'][0]['status'], 'applied')
        self.assertTrue(self.records(self.account)[0]['deleted'])

    def test_geo_fields_and_invalid_totals_cannot_enter_a_summary(self):
        for override in [
            {'route': [[0, 0]]}, {'points': []}, {'distanceM': 4000}, {'durationMs': 0}, {'date': '2026-02-30'},
            {'splits': [{**split, 'lat': 0} for split in self.payload['splits']]},
        ]:
            with self.subTest(fields=list(override)):
                self.assertEqual(self.send({**self.payload, **override}).status_code, 422)
        self.assertEqual(self.records(self.account), [])
