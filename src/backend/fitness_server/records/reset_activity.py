import argparse
import json
import os
import re
import sqlite3
import stat
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path

from ..storage.database import PRIVATE_MODE, Database, json_text
from .activity import ACTIVITY_TASK_KINDS, activity_removal, reset_result

RESET_TABLES = {"activity_reset_runs", "account_activity_resets", "retired_activity_tasks"}
RECORD_COUNTS = ("plan", "workout", "run", "meal", "profileNutritionTarget", "coachDraft", "coachMessage", "coachSettings")
TASK_SELECTION = f"kind IN ({', '.join('?' for _ in ACTIVITY_TASK_KINDS)}) AND user_id IN (SELECT id FROM accounts)"


def readonly_connection(path):
    connection = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True, timeout=5)
    connection.row_factory = sqlite3.Row
    return connection


def check_database(connection, mode):
    tables = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type = 'table'")}
    if "service_metadata" not in tables:
        raise ValueError("指定路径不是健身教练数据库。")
    saved = connection.execute("SELECT value FROM service_metadata WHERE key = 'mode'").fetchone()
    if saved is None or saved[0] != mode:
        raise ValueError("数据库运行模式与 --mode 不一致。")
    return RESET_TABLES.issubset(tables)


def completed_run(connection, reset_id):
    previous = connection.execute("SELECT report FROM activity_reset_runs WHERE id = ?", (reset_id,)).fetchone()
    return json.loads(previous["report"]) if previous else None


def proposed_reset(connection, schema_ready):
    counts = dict.fromkeys(RECORD_COUNTS, 0)
    records = []
    for row in connection.execute(
        "SELECT user_id, kind, id, data FROM records WHERE deleted = 0 "
        "AND kind IN ('profile', 'plan', 'workout', 'run', 'meal', 'coach') AND user_id IN (SELECT id FROM accounts)",
    ):
        removal = activity_removal(row["kind"], row["id"], json.loads(row["data"]) if row["data"] else None)
        if removal is not None:
            label, clean = removal
            counts[label] += 1
            records.append((json_text(clean) if clean is not None else None, int(clean is None),
                            row["user_id"], row["kind"], row["id"]))

    operations = []
    for row in connection.execute(
        "SELECT user_id, operation_id, result FROM sync_operations WHERE user_id IN (SELECT id FROM accounts)",
    ):
        result = json.loads(row["result"])
        if result["status"] == "reset":
            continue
        record = result["record"]
        if activity_removal(record["kind"], record["id"], record["data"]) is not None:
            replacement = reset_result(row["operation_id"], record["kind"], record["id"])
            operations.append((json_text(replacement), row["user_id"], row["operation_id"]))

    retired_filter = (
        " AND NOT EXISTS (SELECT 1 FROM retired_activity_tasks AS retired "
        "WHERE retired.user_id = ai_tasks.user_id AND retired.task_id = ai_tasks.task_id)"
    ) if schema_ready else ""
    tasks, outputs = connection.execute(
        f"SELECT count(*), count(output) FROM ai_tasks WHERE {TASK_SELECTION}{retired_filter}", ACTIVITY_TASK_KINDS,
    ).fetchone()
    report = {
        "accountCount": connection.execute("SELECT count(*) FROM accounts").fetchone()[0],
        "records": counts,
        "revokedShares": connection.execute("SELECT count(*) FROM shares WHERE user_id IN (SELECT id FROM accounts)").fetchone()[0],
        "retiredAiTasks": tasks,
        "removedAiOutputs": outputs,
        "scrubbedSyncResults": len(operations),
    }
    return report, records, operations


def write_backup(database, destination):
    descriptor = os.open(destination, os.O_CREAT | os.O_EXCL | os.O_WRONLY, PRIVATE_MODE)
    try:
        try:
            if stat.S_IMODE(os.fstat(descriptor).st_mode) != PRIVATE_MODE:
                raise ValueError("备份路径须支持 0600 文件权限。")
        finally:
            os.close(descriptor)

        # A separate read connection sees the same committed state while the caller holds BEGIN IMMEDIATE.
        with closing(readonly_connection(database)) as source, closing(sqlite3.connect(destination)) as copy:
            source.backup(copy)
            copy.execute("PRAGMA journal_mode = DELETE")
            if [row[0] for row in copy.execute("PRAGMA quick_check")] != ["ok"]:
                raise ValueError("SQLite 备份未通过完整性检查。")
        with destination.open("rb") as saved:
            os.fsync(saved.fileno())
        directory = os.open(destination.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    except BaseException:
        destination.unlink(missing_ok=True)
        raise


def preview_reset(database, mode, reset_id):
    with closing(readonly_connection(database)) as connection:
        connection.execute("BEGIN")
        ready = check_database(connection, mode)
        previous = completed_run(connection, reset_id) if ready else None
        if previous is not None:
            return {**previous, "alreadyApplied": True, "dryRun": True, "schemaReady": True}
        report, _, _ = proposed_reset(connection, ready)
        return {**report, "resetId": reset_id, "alreadyApplied": False, "dryRun": True, "schemaReady": ready}


def reset_activity(database, mode, reset_id, backup, *, expected_accounts=None):
    with Database(database, mode).write() as connection:
        if not check_database(connection, mode):
            raise ValueError("请先更新服务端并启动一次，安装清理所需的数据表。")
        previous = completed_run(connection, reset_id)
        if previous is not None:
            return {**previous, "alreadyApplied": True}

        report, records, operations = proposed_reset(connection, True)
        if expected_accounts is not None and report["accountCount"] != expected_accounts:
            raise ValueError("现有账户数量与 --expect-accounts 不一致。请重新预览范围。")
        write_backup(database, backup)
        cutoff = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")

        connection.executemany(
            "UPDATE records SET data = ?, deleted = ?, version = version + 1 WHERE user_id = ? AND kind = ? AND id = ?", records,
        )
        connection.executemany("UPDATE sync_operations SET result = ? WHERE user_id = ? AND operation_id = ?", operations)
        connection.execute("DELETE FROM shares WHERE user_id IN (SELECT id FROM accounts)")
        connection.execute(
            f"INSERT OR IGNORE INTO retired_activity_tasks (user_id, task_id, validated_output) "
            f"SELECT user_id, task_id, output IS NOT NULL FROM ai_tasks WHERE {TASK_SELECTION}", ACTIVITY_TASK_KINDS,
        )
        connection.execute(f"UPDATE ai_tasks SET output = NULL WHERE output IS NOT NULL AND {TASK_SELECTION}", ACTIVITY_TASK_KINDS)
        connection.execute(
            "INSERT INTO account_activity_resets (user_id, generation, cutoff) SELECT id, 1, ? FROM accounts WHERE 1 "
            "ON CONFLICT(user_id) DO UPDATE SET generation = generation + 1, cutoff = excluded.cutoff", (cutoff,),
        )
        report.update(resetId=reset_id, resetCutoff=cutoff)
        connection.execute("INSERT INTO activity_reset_runs VALUES (?, ?)", (reset_id, json_text(report)))
        return {**report, "alreadyApplied": False}


def main():
    parser = argparse.ArgumentParser(description="预览或一次性清理现有账户的训练与饮食活动数据。")
    parser.add_argument("--database", required=True, type=Path)
    parser.add_argument("--mode", required=True, choices=("production", "sandbox", "development", "test"))
    parser.add_argument("--reset-id", required=True)
    parser.add_argument("--apply", action="store_true")
    parser.add_argument("--backup", type=Path)
    parser.add_argument("--expect-accounts", type=int)
    args = parser.parse_args()
    if re.fullmatch(r"[a-zA-Z0-9_.:-]{1,128}", args.reset_id) is None:
        parser.error("--reset-id 须为 1 到 128 位字母、数字或 ._:-。")
    if args.apply != (args.backup is not None) or (args.expect_accounts is not None and not args.apply):
        parser.error("执行时同时提供 --apply 和 --backup，--expect-accounts 仅在执行时使用。")
    if args.expect_accounts is not None and args.expect_accounts < 0:
        parser.error("--expect-accounts 须为非负整数。")
    try:
        database = args.database.expanduser().resolve(strict=True)
        if not database.is_file():
            raise ValueError("--database 须为已有数据库文件。")
        if args.apply:
            result = reset_activity(database, args.mode, args.reset_id, args.backup.expanduser(),
                                    expected_accounts=args.expect_accounts)
        else:
            result = preview_reset(database, args.mode, args.reset_id)
    except (OSError, ValueError, sqlite3.Error) as error:
        parser.error(str(error))
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
