import http.client
import json
import os
import re
import shutil
import signal
import site
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from contextlib import closing
from pathlib import Path
from shlex import quote

from fitness_server.storage.database import Database


BACKEND = Path(__file__).resolve().parents[1]
UV = shutil.which("uv") or Path.home() / ".local/bin/uv"
LEGACY_CODE = '''
import sys
from fitness_server.__main__ import main
from fitness_server.accounts.sms import aliyun_sms_credentials
from fitness_server.settings import Settings

if aliyun_sms_credentials() and not Settings.from_environment().allowed_phones:
    print("远程后端启动失败：请在 .env.remote 的 FITNESS_ALLOWED_PHONES 中填写至少一个 +86 手机号，多个号码用逗号分隔。", file=sys.stderr)
    sys.exit(2)
main()
'''


@unittest.skipUnless(sys.platform == "linux" and hasattr(os, "pidfd_open") and Path(UV).is_file(), "requires Linux pidfd and uv")
class RemoteLauncherTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory(prefix="fitness remote test ")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.backend = self.root / "backend"
        self.backend.mkdir()
        backend_id = self.backend.stat()
        lock = Path(f"/tmp/fitness-coach-remote-{os.geteuid()}/{backend_id.st_dev}-{backend_id.st_ino}")
        self.addCleanup(lock.unlink, missing_ok=True)
        self.launcher = self.backend / "run-remote.sh"
        for name in ("run-remote.sh", "pyproject.toml", "uv.lock"):
            shutil.copyfile(BACKEND / name, self.backend / name)
        shutil.copytree(BACKEND / "fitness_server", self.backend / "fitness_server", ignore=shutil.ignore_patterns("__pycache__"))
        self.env = {
            "HOME": str(self.root),
            "PATH": f"{Path(UV).parent}:/usr/bin:/bin",
            "XDG_DATA_HOME": str(self.root / "data"),
            "UV_CACHE_DIR": str(self.root / "uv-cache"),
            "UV_NO_CONFIG": "1",
            "UV_NO_SYNC": "1",
            "UV_OFFLINE": "1",
            "UV_PROJECT_ENVIRONMENT": sys.prefix,
            "UV_PYTHON": sys.executable,
        }
        self.database = self.root / "data/fitness-coach/remote/production.sqlite3"

    def local_port(self):
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            return listener.getsockname()[1]

    def start(self, args, **env):
        log = self.root / f"process-{len(list(self.root.glob('process-*')))}.log"
        with log.open("wb") as output:
            process = subprocess.Popen(
                args, cwd=self.backend, env={**self.env, **env}, stdin=subprocess.DEVNULL,
                stdout=output, stderr=subprocess.STDOUT, start_new_session=True,
            )

        def stop():
            if process.poll() is None:
                os.killpg(process.pid, signal.SIGTERM)
                try:
                    process.wait(timeout=3)
                except subprocess.TimeoutExpired:
                    os.killpg(process.pid, signal.SIGKILL)
                    process.wait(timeout=3)

        self.addCleanup(stop)
        return process, log

    def launch(self, **env):
        return self.start(["bash", self.launcher], **env)

    def read_feedback(self, *args, **env):
        return subprocess.run(
            ["bash", self.launcher, "--feedback", *args], cwd=self.root, env={**self.env, **env},
            capture_output=True, text=True, encoding="utf-8", timeout=8,
        )

    def wait_for(self, ready, running):
        process, log = running
        deadline = time.monotonic() + 8
        while time.monotonic() < deadline and process.poll() is None:
            if ready():
                return
            time.sleep(0.02)
        self.fail(log.read_text())

    def wait_until_healthy(self, port, running):
        def healthy():
            connection = http.client.HTTPConnection("127.0.0.1", port, timeout=0.3)
            try:
                connection.request("GET", "/api/v1/health")
                response = connection.getresponse()
                return response.status == 200 and b'"status":"ok"' in response.read()
            except (OSError, http.client.HTTPException):
                return False
            finally:
                connection.close()

        self.wait_for(healthy, running)

    def start_legacy(self, port, command, **env):
        self.launcher.write_text(
            f"if [[ $# == 1 && $1 == --from-uv ]]; then\n  exec {command}\nfi\n"
            "exec {defaults_fd}<<'DOTENV'\nFITNESS_REMOTE_DEFAULTS_READY=1\nDOTENV\n"
            'exec uv --quiet run --locked --env-file "/proc/self/fd/$defaults_fd" bash "$0" --from-uv\n'
        )
        running = self.launch(
            FITNESS_MODE="production", FITNESS_HOST="127.0.0.1", FITNESS_PORT=str(port), FITNESS_DB_PATH=str(self.database),
            **env,
        )
        self.wait_until_healthy(port, running)
        shutil.copyfile(BACKEND / "run-remote.sh", self.launcher)
        return running

    def test_replaces_legacy_and_current_launchers_and_preserves_database(self):
        (self.backend / ".env").write_text("FITNESS_MODE=development\nFITNESS_HOST=0.0.0.0\nFITNESS_PORT=1\n")
        native = Path(sys.executable).resolve()
        other_python = self.root / native.name
        shutil.copy2(native, other_python)
        self.assertFalse(native.samefile(other_python))
        # Run the earlier module launcher with a binary that has a different inode.
        interpreter_environment = {
            "PYTHONHOME": sys.base_prefix,
            "PYTHONPATH": os.pathsep.join(site.getsitepackages()),
            "LD_LIBRARY_PATH": str(Path(sys.base_prefix) / "lib"),
        }
        other_launcher = " ".join(["env", *(quote(f"{name}={value}") for name, value in interpreter_environment.items()),
                                   quote(str(other_python)), "-m fitness_server"])
        for label, command in (("inline", f"python -c {quote(LEGACY_CODE)}"), ("other_python", other_launcher)):
            with self.subTest(launcher=label):
                port = self.local_port()
                (self.backend / ".env.remote").write_text(f"FITNESS_PORT={port}\n")
                old, _ = self.start_legacy(port, command)
                with closing(sqlite3.connect(self.database)) as db:
                    db.execute("INSERT OR REPLACE INTO service_metadata VALUES ('launcher-test', 'saved')")
                    db.commit()

                first = self.launch()
                old.wait(timeout=8)
                self.wait_until_healthy(port, first)
                self.assertIn("发现已有日常后端", first[1].read_text())

                # The environment takes precedence over .env.remote.
                (self.backend / ".env.remote").write_text("FITNESS_PORT=1\n")
                second = self.launch(FITNESS_PORT=str(port))
                first[0].wait(timeout=8)
                self.wait_until_healthy(port, second)
                with closing(sqlite3.connect(self.database)) as db:
                    self.assertEqual(db.execute("SELECT value FROM service_metadata WHERE key='launcher-test'").fetchone(), ("saved",))

                os.killpg(second[0].pid, signal.SIGINT)
                second[0].wait(timeout=8)
                self.assertIn("Finished server process", second[1].read_text())

    def test_configuration_failures_keep_previous_service(self):
        port = str(self.local_port())
        old = self.launch(FITNESS_PORT=port)
        self.wait_until_healthy(int(port), old)

        for overrides in ({"FITNESS_ALLOWED_PHONES": "invalid"}, {"FITNESS_DB_PATH": str(self.root)}):
            with self.subTest(setting=next(iter(overrides))):
                failed, log = self.launch(FITNESS_PORT=port, **overrides)
                self.assertNotEqual(failed.wait(timeout=8), 0, log.read_text())
                self.assertIsNone(old[0].poll())
                self.wait_until_healthy(int(port), old)

    def test_real_sms_scope_requires_explicit_setting_and_uses_remote_configuration(self):
        port = self.local_port()
        previous = self.launch(FITNESS_PORT=str(port))
        self.wait_until_healthy(port, previous)
        sms_settings = {
            "FITNESS_PORT": str(port),
            "ALIBABA_CLOUD_ACCESS_KEY_ID": "synthetic-access-key",
            "ALIBABA_CLOUD_ACCESS_KEY_SECRET": "synthetic-secret",
            "FITNESS_SMS_SIGN": "测试签名",
            "FITNESS_SMS_TEMPLATE": "synthetic-template",
        }
        for phone_setting in ({}, {"FITNESS_ALLOWED_PHONES": ","}):
            failure, log = self.launch(**sms_settings, **phone_setting)
            self.assertEqual(failure.wait(timeout=8), 2)
            self.assertIn("配置 FITNESS_ALLOWED_PHONES", log.read_text(encoding="utf-8"))
            self.assertIsNone(previous[0].poll())
            self.wait_until_healthy(port, previous)

        (self.backend / ".env").write_text("FITNESS_ALLOWED_PHONES=+8619800000011\n", encoding="utf-8")
        (self.backend / ".env.remote").write_text("FITNESS_ALLOWED_PHONES=\n", encoding="utf-8")
        public = self.launch(**sms_settings)
        previous[0].wait(timeout=8)
        self.wait_until_healthy(port, public)

        def loaded_scope(running):
            log = running[1].read_text(encoding="utf-8")
            started = re.search(r"Started server process \[(\d+)\]", log)
            self.assertIsNotNone(started)
            environment = Path(f"/proc/{started[1]}/environ").read_bytes().split(b"\0")
            return next(entry.partition(b"=")[2] for entry in environment if entry.startswith(b"FITNESS_ALLOWED_PHONES="))

        self.assertEqual(loaded_scope(public), b"")
        restricted = self.launch(**sms_settings, FITNESS_ALLOWED_PHONES="+8619900000022")
        public[0].wait(timeout=8)
        self.wait_until_healthy(port, restricted)
        self.assertEqual(loaded_scope(restricted), b"+8619900000022")

    def test_feedback_reads_default_database_while_daily_service_is_running(self):
        port = self.local_port()
        running = self.launch(FITNESS_PORT=str(port))
        self.wait_until_healthy(port, running)
        reference = "01234567-89ab-4cde-8f01-23456789abcd"
        received_at = "2026-12-03T08:00:00.000Z"
        description = "测试描述\n下一行\x1b[31m\u0085\u202e"
        context = {"page": "training", "activity": "training_rest", "appVersion": "1.4", "pageVersion": 11,
                   "online": True, "errorReferences": ["A1B2C3D4E5F6"]}
        insert = "INSERT INTO feedback_reports(user_id, report_id, description, context, received_at) VALUES (?, ?, ?, ?, ?)"
        owner, phone = "private-feedback-fixture-owner", "+8619800000001"

        with closing(sqlite3.connect(self.database)) as fixture:
            with fixture:
                fixture.executemany("INSERT INTO accounts(id, phone) VALUES (?, ?)", [
                    (owner, phone), ("private-feedback-fixture-other", "+8619800000002"),
                ])
                fixture.execute(insert, (owner, reference, description, json.dumps(context), received_at))
            # Keep the fixture connection open so the reader has to include live WAL commits.
            listed = self.read_feedback("--limit", "1", FITNESS_PORT=str(port))
            self.assertEqual(listed.returncode, 0, listed.stderr)
            summary = json.loads(listed.stdout)
            self.assertEqual(len(summary), 1)
            self.assertEqual(summary[0], {
                "number": 1, "reportId": reference, "receivedAt": received_at,
                "page": "training", "activity": "training_rest",
            })
            detail = self.read_feedback(reference, FITNESS_PORT=str(port))
            self.assertEqual(detail.returncode, 0, detail.stderr)
            self.assertEqual(json.loads(detail.stdout)["context"], context)
            self.assertEqual(json.loads(detail.stdout)["description"], description)
            for private in (owner, phone, "\x1b", "\u0085", "\u202e"):
                self.assertNotIn(private, detail.stdout)

            with fixture:
                fixture.execute(insert, ("private-feedback-fixture-other", reference, "另一份报告", json.dumps(context), received_at))
            ambiguous = self.read_feedback(reference, FITNESS_PORT=str(port))
            self.assertNotEqual(ambiguous.returncode, 0)
            self.assertIn("本机序号", ambiguous.stderr)
            exact = self.read_feedback(str(summary[0]["number"]), FITNESS_PORT=str(port))
            self.assertEqual(exact.returncode, 0, exact.stderr)
            self.assertEqual(json.loads(exact.stdout)["description"], description)
        self.assertIsNone(running[0].poll())
        self.wait_until_healthy(port, running)

    def test_feedback_honors_overrides_without_creating_or_migrating_database(self):
        missing = self.read_feedback()
        self.assertNotEqual(missing.returncode, 0)
        self.assertIn("数据库文件不存在", missing.stderr)
        self.assertFalse(self.database.parent.exists())

        custom = self.backend / "daily feedback #.sqlite3"
        Database(custom, "production").initialize()
        (self.backend / ".env").write_text("FITNESS_DB_PATH=wrong.sqlite3\n", encoding="utf-8")
        (self.backend / ".env.remote").write_text(f'FITNESS_DB_PATH="{custom.name}"\n', encoding="utf-8")
        custom_list = self.read_feedback()
        self.assertEqual(custom_list.returncode, 0, custom_list.stderr)
        self.assertEqual(json.loads(custom_list.stdout), [])
        self.assertFalse(self.database.exists())
        self.assertFalse((self.backend / "wrong.sqlite3").exists())

        old_db = self.root / "previous.sqlite3"
        with closing(sqlite3.connect(old_db)) as connection:
            with connection:
                connection.execute("CREATE TABLE service_metadata (key TEXT, value TEXT)")
                connection.execute("INSERT INTO service_metadata VALUES ('mode', 'production')")
        before = old_db.read_bytes()
        old_list = self.read_feedback(FITNESS_DB_PATH=str(old_db))
        self.assertNotEqual(old_list.returncode, 0)
        self.assertIn("尚无反馈报告表", old_list.stderr)
        self.assertEqual(old_db.read_bytes(), before)

    def test_leaves_unmanaged_listeners_alone(self):
        for mode in ("development", "production"):
            with self.subTest(mode=mode):
                port = str(self.local_port())
                unmanaged = self.start(
                    [sys.executable, "-m", "fitness_server"],
                    FITNESS_MODE=mode, FITNESS_HOST="127.0.0.1", FITNESS_PORT=port,
                    FITNESS_DB_PATH=str(self.root / f"{mode}.sqlite3"), FITNESS_REMOTE_DEFAULTS_READY="1",
                )
                self.wait_until_healthy(int(port), unmanaged)
                failed, log = self.launch(FITNESS_PORT=port)
                self.assertNotEqual(failed.wait(timeout=8), 0, log.read_text())
                self.assertIn("已被占用", log.read_text())
                self.assertFalse(self.database.exists())
                self.wait_until_healthy(int(port), unmanaged)

    def gated_command(self, name):
        bin_dir = self.root / "bin"
        bin_dir.mkdir()
        gate = bin_dir / name
        waiting, release = self.root / "waiting", self.root / "release"
        command = UV if name == "uv" else shutil.which(name)
        gate.write_text(
            "#!/usr/bin/env bash\n"
            f"touch {quote(str(waiting))}\n"
            f"while [[ ! -f {quote(str(release))} ]]; do sleep 0.02; done\n"
            f"exec {quote(str(Path(command).resolve()))} \"$@\"\n"
        )
        gate.chmod(0o700)
        return f"{bin_dir}:{self.env['PATH']}", waiting, release

    def test_rejects_concurrent_launch_while_uv_is_starting(self):
        path, waiting, release = self.gated_command("uv")
        port = str(self.local_port())
        first = self.launch(FITNESS_PORT=port, PATH=path)
        self.wait_for(waiting.exists, first)
        failed, log = self.launch(FITNESS_PORT=port)
        self.assertNotEqual(failed.wait(timeout=8), 0, log.read_text())
        self.assertIn("已有日常后端启动请求正在处理", log.read_text())
        release.touch()
        self.wait_until_healthy(int(port), first)

    def test_delayed_older_launch_cannot_stop_a_newer_service(self):
        path, waiting, release = self.gated_command("flock")
        port = str(self.local_port())
        delayed = self.launch(FITNESS_PORT=port, PATH=path)
        self.wait_for(waiting.exists, delayed)
        newer = self.launch(FITNESS_PORT=port)
        self.wait_until_healthy(int(port), newer)
        release.touch()
        self.assertNotEqual(delayed[0].wait(timeout=8), 0, delayed[1].read_text())
        self.assertIn("本次请求期间已有日常后端启动", delayed[1].read_text())
        self.wait_until_healthy(int(port), newer)

    def test_shutdown_timeout_checks_whether_the_previous_service_released_the_port(self):
        launcher_module = self.backend / "fitness_server/remote_launcher.py"
        launcher_module.write_text(re.sub(r"(?m)^SHUTDOWN_TIMEOUT = .+$", "SHUTDOWN_TIMEOUT = 0.2", launcher_module.read_text()))
        (self.backend / "fitness_server/__main__.py").write_text('''
import os
import signal
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path


class Drain(Exception):
    pass


class LocalHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'{"status":"ok"}')


def main():
    def stop(*args):
        Path("term-received").touch()
        if os.getenv("DRAIN_OLD_SERVICE") == "1":
            raise Drain()

    try:
        with HTTPServer(("127.0.0.1", int(os.environ["FITNESS_PORT"])), LocalHandler) as server:
            signal.signal(signal.SIGTERM, stop)
            server.serve_forever()
    except Drain:
        while not Path("drain-complete").exists():
            time.sleep(0.02)
''')
        for drains in (False, True):
            with self.subTest(drains=drains):
                port = self.local_port()
                term = self.backend / "term-received"
                term.unlink(missing_ok=True)
                old = self.start_legacy(port, f"python -c {quote(LEGACY_CODE)}", DRAIN_OLD_SERVICE=str(int(drains)))
                next_run = self.launch(FITNESS_PORT=str(port))
                self.wait_for(term.exists, old)
                if drains:
                    self.wait_until_healthy(port, next_run)
                    self.assertIn("仍在退出", next_run[1].read_text())
                    self.assertIsNone(old[0].poll())
                    (self.backend / "drain-complete").touch()
                else:
                    self.assertNotEqual(next_run[0].wait(timeout=8), 0, next_run[1].read_text())
                    self.assertIn("退出超时", next_run[1].read_text())
                    self.wait_until_healthy(port, old)
                    os.killpg(old[0].pid, signal.SIGINT)
                old[0].wait(timeout=8)


if __name__ == "__main__":
    unittest.main()
