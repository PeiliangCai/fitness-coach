import argparse
import json
import os
import re
import sqlite3
import unicodedata
from contextlib import closing
from pathlib import Path

from .models import REPORT_ID_PATTERN


class ReadError(Exception):
    pass


def parse_reference(value: str):
    if re.fullmatch(REPORT_ID_PATTERN, value):
        return value.lower()
    if re.fullmatch(r"[0-9]{1,19}", value) and 0 < int(value) <= 2**63 - 1:
        return int(value)
    raise argparse.ArgumentTypeError("请提供报告 UUID 或列表中的本机序号")


def report_summary(row):
    return {"number": row["number"], "reportId": row["report_id"], "receivedAt": row["received_at"]}


def recent_reports(connection, limit):
    rows = connection.execute(
        "SELECT number, report_id, received_at, context FROM feedback_reports ORDER BY number DESC LIMIT ?", (limit,),
    )
    reports = []
    for row in rows:
        context = json.loads(row["context"])
        reports.append({**report_summary(row), "page": context["page"], "activity": context["activity"]})
    return reports


def report_details(connection, reference):
    projection = "SELECT number, report_id, received_at, description, context FROM feedback_reports"
    if isinstance(reference, int):
        rows = connection.execute(projection + " WHERE number = ?", (reference,)).fetchall()
    else:
        rows = connection.execute(projection + " WHERE report_id = ? LIMIT 2", (reference,)).fetchall()
    if not rows:
        raise ReadError("找不到指定报告。")
    if len(rows) > 1:
        raise ReadError("该报告编号对应多条记录，请使用列表中的本机序号。")
    row = rows[0]
    return {**report_summary(row), "description": row["description"], "context": json.loads(row["context"])}


def terminal_json(value):
    output = json.dumps(value, ensure_ascii=False, indent=2)
    # The only raw newlines in JSON are indentation. Escape other terminal and display controls.
    return "".join(
        json.dumps(character)[1:-1]
        if character != "\n" and unicodedata.category(character) in {"Cc", "Cf", "Cs", "Zl", "Zp"}
        else character
        for character in output
    )


def main():
    parser = argparse.ArgumentParser(description="从本机只读查看内测反馈报告。")
    parser.add_argument("reference", nargs="?", type=parse_reference, metavar="报告编号或本机序号")
    parser.add_argument("--limit", type=int, default=20, help="列表条数，默认 20，最多 100")
    args = parser.parse_args()
    if not 1 <= args.limit <= 100:
        parser.error("--limit 须在 1 至 100 之间。")

    configured = os.getenv("FITNESS_DB_PATH")
    if not configured:
        parser.error("请通过 run-remote.sh --feedback 运行，或指定 FITNESS_DB_PATH。")
    try:
        path = Path(configured).expanduser().resolve(strict=True)
        if not path.is_file():
            raise OSError()
    except (OSError, RuntimeError):
        parser.error("反馈数据库文件不存在或无法读取。")

    try:
        with closing(sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)) as connection:
            connection.row_factory = sqlite3.Row
            if not connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'feedback_reports'",
            ).fetchone():
                raise ReadError("此数据库尚无反馈报告表，请确认日常后端已升级并完成启动。")
            result = recent_reports(connection, args.limit) if args.reference is None else report_details(connection, args.reference)
    except ReadError as error:
        parser.error(str(error))
    except (sqlite3.Error, KeyError, TypeError, ValueError):
        parser.error("无法读取反馈数据库。")
    print(terminal_json(result))


if __name__ == "__main__":
    main()
