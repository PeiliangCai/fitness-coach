import hashlib
import json
import re
import time

from fastapi import APIRouter, Request
from pydantic import ValidationError

from ..accounts.routes import Account
from ..api.dependencies import Db
from ..api.errors import ApiError
from ..billing.ledger import MICROS_PER_YUAN, billing_month, charge_task, funds_for_task, wallet_view
from ..storage.database import json_text
from .models import AiTask, MealInput, MealOutput, OUTPUT_MODELS
from .prompts import build_context, messages_for
from .providers import UncertainCall, UnknownUsage, completion_output

router = APIRouter(prefix="/ai")
IN_PROGRESS_SECONDS = 120
UNKNOWN_MEAL_ANSWERS = {"不清楚", "不知道"}


def usage_pending_error():
    return ApiError(409, "AI_USAGE_PENDING", "这项请求的用量需要核对，请保留原任务。")


def invalid_output_error(truncated=False):
    if truncated:
        return ApiError(502, "AI_OUTPUT_TRUNCATED", "模型达到输出上限，未返回完整结果，额度已释放。")
    return ApiError(502, "AI_OUTPUT_INVALID", "模型结果格式不完整，额度已释放。")


def task_response(connection, user_id, output, cost):
    return {"output": output, "costCny": cost / MICROS_PER_YUAN, "wallet": wallet_view(connection, user_id)}


def previous_result(connection, task, request_digest, now):
    if task["request_digest"] != request_digest:
        raise ApiError(409, "AI_TASK_MISMATCH", "这项任务已关联另一份输入，请提交新的资料修订。")
    if task["state"] == "completed":
        return task_response(connection, task["user_id"], json.loads(task["output"]), task["cost"])
    if task["state"] in {"output_invalid", "output_truncated"}:
        raise invalid_output_error(task["state"] == "output_truncated")
    if task["state"] == "released":
        raise ApiError(409, "AI_TASK_RELEASED", "用量核对已结束，额度已释放。")
    if task["state"] == "running" and now - task["started_at"] < IN_PROGRESS_SECONDS:
        raise ApiError(409, "AI_TASK_IN_PROGRESS", "这项请求正在运行，请沿用原任务重试。", True)
    raise usage_pending_error()


def input_signature(task):
    try:
        meal_target = None
        input_data = task.input
        if task.kind == "meal":
            meal = MealInput.model_validate(input_data)
            meal_target = json_text([meal.meal_id, meal.revision, task.tier])
            input_data = meal.model_dump(by_alias=True, exclude_none=True)
        source = json_text([task.kind, task.tier, input_data]).encode()
        if len(source) > 65_536:
            raise ValueError("AI 请求超出容量")
    except (ValidationError, ValueError) as error:
        raise ApiError(422, "INVALID_AI_INPUT", "这份教练请求的格式或长度不符合要求。") from error
    return hashlib.sha256(source).hexdigest(), meal_target


def initial_meal_ranges(connection, user_id, task):
    meal = MealInput.model_validate(task.input)
    if not meal.answers or meal.revision < 2:
        return None

    previous = meal.model_copy(update={"revision": meal.revision - 1, "answers": None})
    initial_input = previous.model_dump(by_alias=True, exclude_none=True)
    first_digest, first_target = input_signature(task.model_copy(update={"input": initial_input}))
    row = connection.execute(
        "SELECT request_digest, output FROM ai_tasks WHERE user_id = ? AND meal_target = ? AND state = 'completed'",
        (user_id, first_target),
    ).fetchone()
    if row is None:
        return None
    empty_answers_digest, _ = input_signature(task.model_copy(update={"input": {**initial_input, "answers": {}}}))
    if row["request_digest"] not in {first_digest, empty_answers_digest}:
        return None
    original = MealOutput.model_validate_json(row["output"])
    if not original.questions or any(meal.answers.get(question.id) not in UNKNOWN_MEAL_ANSWERS for question in original.questions):
        return None
    return original.ranges.model_dump()


def meaningful_output(kind, content, context):
    model = OUTPUT_MODELS[kind].model_validate(completion_output(content), extra="forbid")
    result = model.model_dump(by_alias=True, exclude_none=True)
    if kind == "meal":
        meal = context["meal"]
        initial = meal.get("initialRanges")
        if initial is not None:
            for nutrient, after in result["ranges"].items():
                before = initial[nutrient]
                result["ranges"][nutrient] = [min(before[0], after[0]), max(before[1], after[1])]
            result["questions"] = []
        elif any(question.id in meal.get("answers", {}) for question in model.questions):
            raise ValueError("模型重复询问已回答的事项")
    return result


def audit_usage(usage, reason=None, *, reply=None, http_status=None):
    safe = {
        key: usage[key] for key in (
            "prompt_tokens", "completion_tokens", "total_tokens", "prompt_cache_hit_tokens", "prompt_cache_miss_tokens",
        ) if isinstance(usage, dict) and type(usage.get(key)) is int
    }
    details = usage.get("prompt_tokens_details") if isinstance(usage, dict) else None
    if isinstance(details, dict) and type(details.get("cached_tokens")) is int:
        safe["prompt_tokens_details"] = {"cached_tokens": details["cached_tokens"]}
    details = usage.get("completion_tokens_details") if isinstance(usage, dict) else None
    if isinstance(details, dict) and type(details.get("reasoning_tokens")) is int:
        safe["completion_tokens_details"] = {"reasoning_tokens": details["reasoning_tokens"]}
    if reply is not None:
        if reply.model and re.fullmatch(r"[a-zA-Z0-9_./:-]{1,128}", reply.model):
            safe["providerModel"] = reply.model
        if reply.finish_reason and re.fullmatch(r"[a-z_]{1,32}", reply.finish_reason):
            safe["finishReason"] = reply.finish_reason
        safe["contentBytes"] = len(reply.content.encode("utf-8", errors="replace")) if isinstance(reply.content, str) else 0
        http_status = reply.http_status
    if http_status is not None:
        safe["httpStatus"] = http_status
    if reason:
        safe["reason"] = reason
    return json_text(safe)


def save_pending(db, user_id, task_id, provider_id, usage, output=None):
    with db.write() as connection:
        connection.execute(
            "UPDATE ai_tasks SET state = 'usage_pending', provider_id = ?, usage = ?, output = ? "
            "WHERE user_id = ? AND task_id = ? AND state = 'running'",
            (provider_id, usage, json_text(output) if output is not None else None, user_id, task_id),
        )


@router.post("/tasks")
def run_task(data: AiTask, request: Request, db: Db, user_id: Account):
    request_digest, meal_target = input_signature(data)
    now = int(time.time())
    provider = request.app.state.coaching
    with db.write() as connection:
        row = connection.execute("SELECT * FROM ai_tasks WHERE user_id = ? AND task_id = ?", (user_id, data.task_id)).fetchone()
        if row is None and meal_target is not None:
            row = connection.execute("SELECT * FROM ai_tasks WHERE user_id = ? AND meal_target = ?", (user_id, meal_target)).fetchone()
        if row is not None:
            return previous_result(connection, row, request_digest, now)
        context = build_context(connection, user_id, data)
        if data.kind == "meal":
            initial = initial_meal_ranges(connection, user_id, data)
            if initial is not None:
                context["meal"]["initialRanges"] = initial
        if provider is None or provider.models[data.tier] not in provider.prices:
            raise ApiError(503, "AI_NOT_CONFIGURED", "所选档位的模型和费率尚未配置。")
        model = provider.models[data.tier]
        price = provider.prices[model]
        messages = messages_for(data.kind, context)
        if sum(len(message["content"].encode()) for message in messages) > 80_000:
            raise ApiError(422, "INVALID_AI_INPUT", "这份教练请求及近期记录超过处理容量。")
        maximum = price.maximum(messages, provider.output_limit)
        month = billing_month()
        gift, paid = funds_for_task(connection, user_id, month, data.kind, data.tier, maximum)
        connection.execute(
            "INSERT INTO ai_tasks (user_id, task_id, meal_target, request_digest, kind, tier, state, started_at, "
            "model, price, gift_month, hold_gift, hold_paid) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?)",
            (user_id, data.task_id, meal_target, request_digest, data.kind, data.tier, now, model, json_text(price.snapshot()), month, gift, paid),
        )

    try:
        reply = provider.complete(model, messages, data.kind, context)
    except ApiError:
        with db.write() as connection:
            connection.execute("DELETE FROM ai_tasks WHERE user_id = ? AND task_id = ? AND state = 'running'", (user_id, data.task_id))
        raise
    except UncertainCall as error:
        reply = error.reply
        usage = audit_usage(reply.usage if reply else None, str(error), reply=reply, http_status=error.http_status)
        save_pending(db, user_id, data.task_id, reply.provider_id if reply else None, usage)
        raise usage_pending_error() from error

    truncated = reply.finish_reason == "length"
    output = None
    if not truncated:
        try:
            output = meaningful_output(data.kind, reply.content, context)
        except (ValidationError, ValueError):
            pass

    try:
        if reply.model and reply.model != model and not reply.model.startswith(f"{model}-"):
            raise UnknownUsage("unexpected model")
        cost = price.cost(reply.usage)
        if cost > maximum:
            raise UnknownUsage("over reserved estimate")
    except UnknownUsage as error:
        save_pending(db, user_id, data.task_id, reply.provider_id, audit_usage(reply.usage, str(error), reply=reply), output)
        raise usage_pending_error() from error

    with db.write() as connection:
        task = connection.execute("SELECT * FROM ai_tasks WHERE user_id = ? AND task_id = ?", (user_id, data.task_id)).fetchone()
        if task["state"] != "running":
            return previous_result(connection, task, request_digest, int(time.time()))
        usage = audit_usage(reply.usage, reply=reply)
        if output is None:
            connection.execute(
                "UPDATE ai_tasks SET state = ?, provider_id = ?, usage = ?, cost = ? WHERE user_id = ? AND task_id = ?",
                ("output_truncated" if truncated else "output_invalid", reply.provider_id, usage, cost, user_id, data.task_id),
            )
        else:
            charge_task(connection, task, cost)
            connection.execute(
                "UPDATE ai_tasks SET state = 'completed', provider_id = ?, usage = ?, output = ?, cost = ? WHERE user_id = ? AND task_id = ?",
                (reply.provider_id, usage, json_text(output), cost, user_id, data.task_id),
            )
            return task_response(connection, user_id, output, cost)
    raise invalid_output_error(truncated)
