import json
import logging
import os
import re
import sqlite3
import stat
from contextlib import contextmanager
from pathlib import Path

logger = logging.getLogger(__name__)
PRIVATE_MODE = 0o600


def json_text(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False, sort_keys=True)


def uses_windows_permissions(device):
    device_id = f"{os.major(device)}:{os.minor(device)}"
    try:
        mounts = Path("/proc/self/mountinfo").read_text(encoding="utf-8", errors="replace")
    except OSError:
        return False
    for line in mounts.splitlines():
        mount, _, filesystem = line.partition(" - ")
        fields = mount.split()
        if len(fields) > 5 and fields[2] == device_id:
            kind, _, source = filesystem.partition(" ")
            options = re.split("[,;]", f"{fields[5]},{source}")
            if kind == "drvfs" or (kind == "9p" and "aname=drvfs" in options):
                return "metadata" not in options
    return False


def private_file(path, optional=False):
    try:
        existing = path.lstat()
        if not stat.S_ISREG(existing.st_mode):
            raise RuntimeError(f"SQLite 数据文件须是普通文件：{path}")
        if stat.S_IMODE(existing.st_mode) == PRIVATE_MODE:
            return True
        try:
            path.chmod(PRIVATE_MODE, follow_symlinks=False)
        except FileNotFoundError:
            raise
        except (OSError, NotImplementedError) as error:
            if uses_windows_permissions(existing.st_dev):
                return False
            raise RuntimeError(f"无法限制 SQLite 数据文件的权限：{path}") from error
        if stat.S_IMODE(path.lstat().st_mode) == PRIVATE_MODE:
            return True
        if uses_windows_permissions(existing.st_dev):
            return False
        raise RuntimeError(f"SQLite 数据文件未应用 0600 权限：{path}")
    except FileNotFoundError:
        if optional:
            return True
        raise


class Database:
    def __init__(self, path: Path, mode: str):
        self.path = path
        self.mode = mode

    @contextmanager
    def connect(self):
        connection = sqlite3.connect(self.path, timeout=5)
        try:
            connection.row_factory = sqlite3.Row
            connection.execute("PRAGMA foreign_keys = ON")
            yield connection
        finally:
            connection.close()

    @contextmanager
    def write(self):
        with self.connect() as connection, connection:
            connection.execute("BEGIN IMMEDIATE")
            yield connection

    def secure_files(self):
        if os.name != "posix":
            return True
        database_private = private_file(self.path)
        sidecars_private = [
            private_file(self.path.with_name(self.path.name + suffix), optional=True)
            for suffix in ("-wal", "-shm", "-journal")
        ]
        return database_private and all(sidecars_private)

    def initialize(self):
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        try:
            descriptor = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, PRIVATE_MODE)
        except FileExistsError:
            pass
        else:
            os.close(descriptor)

        private_before_open = self.secure_files()
        with self.write() as connection:
            tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
            if tables:
                if "service_metadata" not in tables:
                    raise RuntimeError("FITNESS_DB_PATH 指向其他 SQLite 数据库")
                saved = connection.execute("SELECT value FROM service_metadata WHERE key = 'mode'").fetchone()
                if saved is None or saved[0] != self.mode:
                    raise RuntimeError("数据库所属运行模式不同，请为当前模式使用独立数据库")
            schema = Path(__file__).with_name("schema.sql").read_text(encoding="utf-8")
            for statement in schema.split(";"):
                if statement.strip():
                    connection.execute(statement)
            connection.execute("INSERT OR IGNORE INTO service_metadata VALUES ('mode', ?)", (self.mode,))

        with self.connect() as connection:
            connection.execute("PRAGMA journal_mode = WAL")
        if not self.secure_files() or not private_before_open:
            logger.warning("WSL DrvFS 未应用 SQLite 文件的 0600 权限。请在 Windows 中限制数据库目录的访问权限。")
