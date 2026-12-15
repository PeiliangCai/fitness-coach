import argparse
import json
import time
from decimal import Decimal, InvalidOperation

from .billing.ledger import MICROS_PER_YUAN, charge_task
from .settings import Settings
from .storage.database import Database, json_text

WAIT_FOR_INTERRUPTED_TASK = 15 * 60


def pending_tasks(db):
    with db.connect() as connection:
        return [dict(row) for row in connection.execute(
            "SELECT user_id, task_id, model, price, state, started_at, provider_id, usage, hold_gift, hold_paid, "
            "(output IS NOT NULL OR EXISTS (SELECT 1 FROM retired_activity_tasks AS retired "
            "WHERE retired.user_id = ai_tasks.user_id AND retired.task_id = ai_tasks.task_id "
            "AND retired.validated_output = 1)) AS has_output FROM ai_tasks WHERE state = 'usage_pending' "
            "OR (state = 'running' AND started_at <= ?) ORDER BY started_at",
            (int(time.time()) - WAIT_FOR_INTERRUPTED_TASK,),
        )]


def resolve_task(db, user_id, task_id, reference, cost):
    with db.write() as connection:
        task = connection.execute("SELECT * FROM ai_tasks WHERE user_id = ? AND task_id = ?", (user_id, task_id)).fetchone()
        if task is None or (task["state"] != "usage_pending" and not (
            task["state"] == "running" and task["started_at"] <= int(time.time()) - WAIT_FOR_INTERRUPTED_TASK
        )):
            raise ValueError("指定任务未处于可对账状态")
        audit = json.loads(task["usage"]) if task["usage"] else {}
        audit["reconciliation"] = {"reference": reference, "time": int(time.time()), "billedMicros": cost}
        state = "released"
        if cost is not None:
            validated_output = task["output"] is not None or connection.execute(
                "SELECT 1 FROM retired_activity_tasks WHERE user_id = ? AND task_id = ? AND validated_output = 1", (user_id, task_id),
            ).fetchone() is not None
            if not validated_output:
                raise ValueError("任务缺少通过校验的输出，只能释放预留额度")
            charge_task(connection, task, cost)
            state = "completed"
        connection.execute(
            "UPDATE ai_tasks SET state = ?, usage = ?, cost = ? WHERE user_id = ? AND task_id = ?",
            (state, json_text(audit), cost, user_id, task_id),
        )
    return {"taskId": task_id, "state": state, "costCny": cost / MICROS_PER_YUAN if cost is not None else None}


def as_micros(value):
    try:
        micros = Decimal(value) * MICROS_PER_YUAN
        if not micros.is_finite() or micros < 0 or micros != micros.to_integral_value():
            raise InvalidOperation()
        return int(micros)
    except InvalidOperation as error:
        raise argparse.ArgumentTypeError("需提供最多六位小数的已核对人民币金额") from error


def main():
    parser = argparse.ArgumentParser(description="查看或处理待核对的 AGICTO 项目账单")
    group = parser.add_mutually_exclusive_group()
    group.add_argument("--settle-cny", type=as_micros)
    group.add_argument("--release", action="store_true")
    parser.add_argument("--user-id")
    parser.add_argument("--task-id")
    parser.add_argument("--billing-reference")
    args = parser.parse_args()
    mutating = args.settle_cny is not None or args.release
    if mutating and not (args.user_id and args.task_id and args.billing_reference and len(args.billing_reference) <= 128):
        parser.error("结算或释放须提供 --user-id、--task-id 和真实账单参考 --billing-reference")
    settings = Settings.from_environment()
    db = Database(settings.db_path, settings.mode)
    if not db.path.is_file():
        parser.error("当前配置的账本数据库不存在")
    db.initialize()
    try:
        result = resolve_task(db, args.user_id, args.task_id, args.billing_reference, args.settle_cny) if mutating else pending_tasks(db)
    except ValueError as error:
        parser.error(str(error))
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
