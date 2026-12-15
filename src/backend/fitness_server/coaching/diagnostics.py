import json
import logging
import os
import stat
from datetime import datetime, timezone
from logging.handlers import RotatingFileHandler
from pathlib import Path
from secrets import token_hex

from pydantic import ValidationError


LOGGER = logging.getLogger("uvicorn.error")
MAX_LOG_BYTES = 1024 * 1024
LOG_BACKUPS = 3
OUTPUT_FIELDS = frozenset({
    "ranges", "kcal", "protein", "carbs", "fat", "questions", "assumptions", "id", "prompt", "options",
    "reply", "topic", "plan", "name", "days", "type", "title", "exercises", "sets", "repsMin", "repsMax",
    "weightKg", "restSeconds", "progression", "rationale", "evidence", "nutrition", "explanation",
    "operations", "status", "op", "targets", "fields", "items", "after", "repeatCount", "side", "seconds", "reps",
    "change", "insert", "remove", "target", "relativeTo", "placement", "move", "swap",
})
USAGE_FIELDS = frozenset({"prompt_tokens", "completion_tokens", "total_tokens", "cached_tokens", "prompt_cache_hit_tokens", "prompt_cache_miss_tokens"})


def new_reference():
    return token_hex(6).upper()


def output_diagnostic(error):
    if isinstance(error, json.JSONDecodeError):
        return {"errorType": "invalid_json", "line": error.lineno, "column": error.colno}
    if isinstance(error, ValidationError):
        fields = []
        for issue in error.errors(include_url=False, include_context=False, include_input=False)[:8]:
            path = ".".join(
                str(item) if type(item) is int or item in OUTPUT_FIELDS else "<field>" for item in issue["loc"]
            )
            fields.append({"path": path or "$", "issue": issue["type"]})
        return {"errorType": "invalid_schema", "fields": fields}
    return {"errorType": "invalid_content"}


def metering_diagnostic(error):
    reason = error.args[0]
    if reason in USAGE_FIELDS:
        return {"errorType": "invalid_token_count", "fields": [{"path": f"usage.{reason}", "issue": "invalid"}]}
    codes = {
        "usage": "missing_usage",
        "cache usage": "invalid_cache_usage",
        "unexpected model": "unexpected_model",
        "over reserved estimate": "reservation_exceeded",
    }
    return {"errorType": codes.get(reason, "invalid_usage")}


class PrivateErrorLog(RotatingFileHandler):
    def __init__(self, path):
        super().__init__(path, maxBytes=MAX_LOG_BYTES, backupCount=LOG_BACKUPS, encoding="utf-8", delay=True)
        self.reported_error = False

    def _open(self):
        if os.name != "posix":
            raise PermissionError("Private coach error logs require POSIX permissions")
        directory = Path(self.baseFilename).parent
        directory.mkdir(mode=0o700, parents=True, exist_ok=True)
        info = directory.lstat()
        if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077:
            raise PermissionError("Coach error log directory must be private")

        flags = os.O_APPEND | os.O_CREAT | os.O_WRONLY | os.O_NONBLOCK | os.O_NOFOLLOW
        descriptor = os.open(self.baseFilename, flags, 0o600)
        try:
            info = os.fstat(descriptor)
            if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_mode & 0o077 or info.st_nlink != 1:
                raise PermissionError("Coach error log must be a private regular file")
            return os.fdopen(descriptor, self.mode, encoding=self.encoding)
        except Exception:
            os.close(descriptor)
            raise

    def handleError(self, record):
        if not self.reported_error:
            self.reported_error = True
            LOGGER.warning("无法写入教练故障日志文件，诊断仍可在服务错误输出中查询。")


class CoachingDiagnostics:
    def __init__(self, mode, path=None):
        if path is None and mode == "production":
            try:
                path = Path.home() / ".local" / "state" / "fitness-coach" / "coach-errors.log"
            except RuntimeError:
                LOGGER.warning("未找到教练故障日志目录，诊断仍可在服务错误输出中查询。")
        self.file_log = PrivateErrorLog(path) if path is not None else None

    def record(self, kind, reference, stage, diagnostic):
        line = json.dumps({
            "event": "ai_task_failure",
            "time": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "kind": kind,
            "reference": reference,
            "stage": stage,
            **diagnostic,
        }, separators=(",", ":"))
        LOGGER.warning("%s", line)
        if self.file_log is not None:
            self.file_log.handle(logging.LogRecord(LOGGER.name, logging.WARNING, __file__, 0, line, (), None))

    def close(self):
        if self.file_log is not None:
            try:
                self.file_log.close()
            except OSError:
                self.file_log.handleError(None)
