import hashlib
import json
import re
import time
import unicodedata

from fastapi import APIRouter, Request
from pydantic import ValidationError

from ..accounts.routes import Account
from ..api.dependencies import Db
from ..api.errors import ApiError
from ..billing.ledger import MICROS_PER_YUAN, billing_month, charge_task, funds_for_task, wallet_view
from ..records.activity import ACTIVITY_TASK_KINDS, account_reset, retired_activity_task
from ..storage.database import json_text
from .chat import HEALTH_REFERRAL, OUTSIDE_SCOPE, chat_decision, preflight_chat, scope_guidance
from .diagnostics import metering_diagnostic, new_reference, output_diagnostic
from .meal import is_unknown_answer, normalize_meal_output
from .models import AiTask, MealInput, MealOutput, OUTPUT_MODELS
from .nutrition import complete_nutrition_output
from .plan_import import normalize_import_output
from .plan_revision import MAX_REVISION_REQUEST_BYTES, PlanRevisionOutput, revise_template, revision_too_large
from .prompts import build_context, messages_for
from .providers import UncertainCall, UnknownUsage, completion_output

router = APIRouter(prefix="/ai")
IN_PROGRESS_SECONDS = 120
PROVIDER_ERRORS = {
    "AI_PROVIDER_UNAVAILABLE": "教练暂时连不上。请稍后重试原请求。",
    "AI_NOT_CONFIGURED": "这个档位暂时不可用。请切换档位或稍后再试。",
    "AI_PROVIDER_REJECTED": "这次没能完成。请检查填写内容后再试。",
}
UNCERTAIN_PROBLEMS = frozenset({
    "provider_response_interrupted", "provider_http_error_with_usage", "provider_http_error", "provider_invalid_envelope",
})


def with_reference(message, reference):
    return f"{message}（排查号：{reference}）" if reference else message


def usage_pending_error(reference=None):
    return ApiError(409, "AI_USAGE_PENDING", with_reference("本次结果还在确认。请稍后重试原请求。", reference))


def activity_reset_error():
    return ApiError(409, "AI_DATA_RESET", "训练和饮食记录已重置。请同步最新记录后重新提交。")


def invalid_output_error(kind, truncated, reference=None):
    code = "AI_OUTPUT_TRUNCATED" if truncated else "AI_OUTPUT_INVALID"
    messages = {
        "meal": "这次没能估算。请打开这餐并重新保存。",
        "chat": "这次没能回复。请重新发送这条消息。",
        "plan_import": "这次未能整理完整课程。请检查识别文字后重试。",
    }
    return ApiError(502, code, with_reference(messages.get(kind, "这次没能生成草案。请返回检查要求，再重新生成。"), reference))


def task_response(connection, user_id, output, cost):
    return {"output": output, "costCny": cost / MICROS_PER_YUAN, "wallet": wallet_view(connection, user_id)}


def previous_result(connection, task, request_digest, now, log_failure):
    if task["request_digest"] != request_digest:
        raise ApiError(409, "AI_TASK_MISMATCH", "这项任务已关联另一份输入，请提交新的资料修订。")
    if task["state"] == "completed":
        return task_response(connection, task["user_id"], json.loads(task["output"]), task["cost"])
    reference = json.loads(task["usage"]).get("reference") if task["usage"] else None
    if task["state"] in {"output_invalid", "output_truncated"}:
        raise invalid_output_error(task["kind"], task["state"] == "output_truncated", reference)
    if task["state"] == "released":
        raise ApiError(409, "AI_TASK_RELEASED", with_reference("这次请求已结束。请重新提交。", reference))
    if task["state"] == "running":
        if now - task["started_at"] < IN_PROGRESS_SECONDS:
            raise ApiError(409, "AI_TASK_IN_PROGRESS", "教练还在处理。请稍等片刻再试。", True)
        if reference:
            log_failure(task["kind"], reference, "provider", {"errorType": "task_interrupted"})
    raise usage_pending_error(reference)


def input_signature(task):
    try:
        meal_target = None
        input_data = task.input
        if task.kind == "meal":
            meal = MealInput.model_validate(input_data)
            if meal.confirmation is not None and task.tier != "basic":
                raise ValueError("确认后使用基础档估餐")
            meal_target = json_text([meal.meal_id, meal.revision, task.tier])
            input_data = meal.model_dump(by_alias=True, exclude_none=True)
        source = json_text([task.kind, task.tier, input_data]).encode()
        if task.kind == "plan" and "sourceTemplate" in input_data:
            if len(source) > MAX_REVISION_REQUEST_BYTES:
                raise revision_too_large()
        elif len(source) > 65_536:
            raise ValueError("AI 请求超出容量")
    except (ValidationError, ValueError, RecursionError) as error:
        raise ApiError(422, "INVALID_AI_INPUT", "这份教练请求的格式或长度不符合要求。") from error
    return hashlib.sha256(source).hexdigest(), meal_target


def initial_meal_ranges(connection, user_id, task):
    meal = MealInput.model_validate(task.input)
    if not meal.answers or meal.revision < 2:
        return None

    row = connection.execute(
        "SELECT request_digest, output, json_extract(meal_target, '$[1]') AS revision FROM ai_tasks "
        "WHERE user_id = ? AND state = 'completed' AND output IS NOT NULL AND json_extract(meal_target, '$[0]') = ? "
        "AND json_extract(meal_target, '$[2]') = ? AND json_extract(meal_target, '$[1]') < ? "
        "ORDER BY revision DESC LIMIT 1",
        (user_id, meal.meal_id, task.tier, meal.revision),
    ).fetchone()
    if row is None:
        return None
    previous = meal.model_copy(update={"revision": row["revision"], "answers": None})
    initial_input = previous.model_dump(by_alias=True, exclude_none=True)
    first_digest, _ = input_signature(task.model_copy(update={"input": initial_input}))
    empty_answers_digest, _ = input_signature(task.model_copy(update={"input": {**initial_input, "answers": {}}}))
    if row["request_digest"] not in {first_digest, empty_answers_digest}:
        return None
    original = MealOutput.model_validate(normalize_meal_output(json.loads(row["output"])))
    if not original.questions or any(not is_unknown_answer(meal.answers.get(question.id)) for question in original.questions):
        return None
    return original.ranges.model_dump()


def meaningful_output(kind, content, context):
    value = completion_output(content)
    if kind == "plan" and (revision := context.get("planRevision")) is not None:
        result = PlanRevisionOutput.model_validate(value)
        if result.status == "off_topic":
            return OUTSIDE_SCOPE.model_dump(), False
        if result.status == "unsafe":
            return HEALTH_REFERRAL.model_dump(), False
        if result.status == "reply":
            return {"reply": result.reply, "options": list(dict.fromkeys(result.options))}, True
        edited = revise_template(revision.source_template, result.operations)
        if edited is None:
            return {"reply": "现在的训练计划已经包含这些设置。你还想调整哪个项目？", "options": []}, False
        return {"plan": edited, "rationale": result.reply, "evidence": ["以你选中的训练计划和本次调整要求为依据。"]}, True
    if kind == "meal":
        meal = context["meal"]
        value = normalize_meal_output(value, answered="confirmation" in meal or bool(meal.get("answers")))
    model = OUTPUT_MODELS[kind].model_validate(value, extra="forbid")
    if kind == "chat":
        chat, billable = chat_decision(model)
        return chat.model_dump(), billable
    if kind == "plan_import":
        result = normalize_import_output(model, context["lines"])
        billable = any(day["type"] == "train" for day in result["days"])
        return (result if billable else {"days": []}), billable

    result = model.model_dump(by_alias=True, exclude_none=True)
    if kind == "nutrition":
        result = complete_nutrition_output(result, context)
    if kind == "meal":
        initial = context["meal"].get("initialRanges")
        if initial is not None:
            for nutrient, after in result["ranges"].items():
                before = initial[nutrient]
                result["ranges"][nutrient] = [min(before[0], after[0]), max(before[1], after[1])]
            if not result["assumptions"]:
                result["assumptions"] = ["未提供更具体的份量、配料或做法，估算保留初步范围。"]
    return result, True


def audit_usage(usage, *, reply=None, http_status=None, reference=None, diagnostic=None):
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
        if reply.finish_reason in ("stop", "length", "content_filter", "tool_calls", "function_call"):
            safe["finishReason"] = reply.finish_reason
        safe["contentBytes"] = len(reply.content.encode("utf-8", errors="replace")) if isinstance(reply.content, str) else 0
        http_status = reply.http_status if reply.http_status is not None else http_status
    if type(http_status) is int and 100 <= http_status <= 599:
        safe["httpStatus"] = http_status
    if reference:
        safe["reference"] = reference
    if diagnostic:
        safe["diagnostic"] = diagnostic
    return json_text(safe)


def provider_reference(reply):
    value = reply.provider_id if reply else None
    if isinstance(value, str) and re.fullmatch(r"[a-zA-Z0-9_.:-]{1,128}", value) and not re.search(r"(?<![0-9])1[3-9][0-9]{9}(?![0-9])", value):
        return value
    return None


def save_pending(db, user_id, task_id, provider_id, usage, output=None):
    with db.write() as connection:
        retired = retired_activity_task(connection, user_id, task_id)
        if retired and output is not None:
            # Reconciliation still needs to know that the removed output passed validation.
            connection.execute(
                "UPDATE retired_activity_tasks SET validated_output = 1 WHERE user_id = ? AND task_id = ?", (user_id, task_id),
            )
        connection.execute(
            "UPDATE ai_tasks SET state = 'usage_pending', provider_id = ?, usage = ?, output = ? "
            "WHERE user_id = ? AND task_id = ? AND state = 'running'",
            (provider_id, usage, json_text(output) if output is not None and not retired else None, user_id, task_id),
        )
    return retired


def record_pending(db, user_id, data, log_failure, reference, stage, diagnostic, *, reply=None, http_status=None, output=None):
    status = reply.http_status if reply and reply.http_status is not None else http_status
    if type(status) is int and 100 <= status <= 599:
        diagnostic = {**diagnostic, "httpStatus": status}
    log_failure(data.kind, reference, stage, diagnostic)
    usage = audit_usage(reply.usage if reply else None, reply=reply, http_status=status, reference=reference, diagnostic=diagnostic)
    if save_pending(db, user_id, data.task_id, provider_reference(reply), usage, output):
        return activity_reset_error()
    return usage_pending_error(reference)


@router.post("/tasks")
def run_task(data: AiTask, request: Request, db: Db, user_id: Account):
    now = int(time.time())
    provider = request.app.state.coaching
    log_failure = request.app.state.coaching_diagnostics.record
    with db.write() as connection:
        if data.kind in ACTIVITY_TASK_KINDS:
            marker = account_reset(connection, user_id)
            if (data.reset_generation or 0) != marker["resetGeneration"]:
                raise activity_reset_error()
        if retired_activity_task(connection, user_id, data.task_id):
            raise activity_reset_error()
        request_digest, meal_target = (None, None) if data.lookup_only and data.kind != "meal" else input_signature(data)
        row = connection.execute("SELECT * FROM ai_tasks WHERE user_id = ? AND task_id = ?", (user_id, data.task_id)).fetchone()
        if row is None and meal_target is not None:
            row = connection.execute("SELECT * FROM ai_tasks WHERE user_id = ? AND meal_target = ?", (user_id, meal_target)).fetchone()
            if row is not None and retired_activity_task(connection, user_id, row["task_id"]):
                raise activity_reset_error()
        if row is not None:
            if request_digest is None:
                request_digest, _ = input_signature(data)
            return previous_result(connection, row, request_digest, now, log_failure)
        if data.lookup_only:
            raise ApiError(404, "AI_TASK_NOT_FOUND", "服务端没有收到这项教练任务，请重新提交。")
        context = build_context(connection, user_id, data)
        month = billing_month()
        revision = context.get("planRevision")
        local_output = None
        if data.kind == "chat":
            local_output = preflight_chat(context["message"], context["history"])
        elif revision is not None:
            local_output = scope_guidance(unicodedata.normalize("NFKC", revision.feedback).strip())
        if local_output is not None:
            output = local_output.model_dump()
            connection.execute(
                "INSERT INTO ai_tasks (user_id, task_id, request_digest, kind, tier, state, started_at, "
                "model, price, gift_month, hold_gift, hold_paid, output, cost) "
                "VALUES (?, ?, ?, ?, ?, 'completed', ?, 'local', '{}', ?, 0, 0, ?, 0)",
                (user_id, data.task_id, request_digest, data.kind, data.tier, now, month, json_text(output)),
            )
            return task_response(connection, user_id, output, 0)
        if data.kind == "meal" and "confirmation" not in context["meal"]:
            initial = initial_meal_ranges(connection, user_id, data)
            if initial is not None:
                context["meal"]["initialRanges"] = initial
        reference = new_reference()
        model = provider.models.get(data.tier) if provider is not None else None
        if model is None or model not in provider.prices:
            log_failure(data.kind, reference, "configuration", {"errorType": "tier_unavailable", "tier": data.tier})
            raise ApiError(503, "AI_NOT_CONFIGURED", with_reference(PROVIDER_ERRORS["AI_NOT_CONFIGURED"], reference))
        price = provider.prices[model]
        messages = messages_for(data.kind, context)
        if sum(len(message["content"].encode()) for message in messages) > 80_000:
            if revision is not None:
                raise revision_too_large()
            raise ApiError(422, "INVALID_AI_INPUT", "这份教练请求及近期记录超过处理容量。")
        maximum = price.maximum(messages, provider.output_limit)
        gift, paid = funds_for_task(connection, user_id, month, data.kind, data.tier, maximum)
        connection.execute(
            "INSERT INTO ai_tasks (user_id, task_id, meal_target, request_digest, kind, tier, state, started_at, "
            "model, price, gift_month, hold_gift, hold_paid, usage) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?)",
            (user_id, data.task_id, meal_target, request_digest, data.kind, data.tier, now, model,
             json_text(price.snapshot()), month, gift, paid, audit_usage(None, reference=reference)),
        )

    try:
        reply = provider.complete(model, messages, data.kind, context)
    except ApiError as error:
        with db.write() as connection:
            retired = retired_activity_task(connection, user_id, data.task_id)
            connection.execute("DELETE FROM ai_tasks WHERE user_id = ? AND task_id = ? AND state = 'running'", (user_id, data.task_id))
        if retired:
            raise activity_reset_error() from None
        if error.code == "QA_BUDGET_LIMIT":
            raise
        code = error.code if error.code in PROVIDER_ERRORS else "AI_PROVIDER_REJECTED"
        diagnostic = {"errorType": code.lower()}
        status = getattr(error, "http_status", None)
        if type(status) is int and 100 <= status <= 599:
            diagnostic["httpStatus"] = status
        log_failure(data.kind, reference, "provider", diagnostic)
        raise ApiError(503, code, with_reference(PROVIDER_ERRORS[code], reference), code == "AI_PROVIDER_UNAVAILABLE" and error.retryable) from None
    except UncertainCall as error:
        error_type = error.error_type if error.error_type in UNCERTAIN_PROBLEMS else "provider_uncertain"
        raise record_pending(db, user_id, data, log_failure, reference, "provider", {"errorType": error_type},
                             reply=error.reply, http_status=error.http_status) from None
    except Exception:
        raise record_pending(db, user_id, data, log_failure, reference, "provider", {"errorType": "provider_exception"}) from None

    truncated = reply.finish_reason == "length"
    output = None
    billable = True
    diagnostic = {"errorType": "truncated"} if truncated else None
    if not truncated:
        try:
            output, billable = meaningful_output(data.kind, reply.content, context)
        except (ValueError, RecursionError) as error:
            diagnostic = output_diagnostic(error)
    if diagnostic is not None:
        log_failure(data.kind, reference, "output", diagnostic)

    cost = 0
    try:
        if reply.model and reply.model != model and not reply.model.startswith(f"{model}-"):
            raise UnknownUsage("unexpected model")
        reported_cost = price.cost(reply.usage)
        if reported_cost > maximum:
            raise UnknownUsage("over reserved estimate")
        if billable:
            cost = reported_cost
    except UnknownUsage as error:
        metering_problem = metering_diagnostic(error)
        if billable:
            if diagnostic is not None:
                metering_problem["output"] = diagnostic
            raise record_pending(db, user_id, data, log_failure, reference, "metering", metering_problem, reply=reply, output=output) from None
        log_failure(data.kind, reference, "metering", metering_problem)
        diagnostic = metering_problem

    with db.write() as connection:
        task = connection.execute("SELECT * FROM ai_tasks WHERE user_id = ? AND task_id = ?", (user_id, data.task_id)).fetchone()
        retired = retired_activity_task(connection, user_id, data.task_id)
        if task["state"] != "running":
            if retired:
                raise activity_reset_error()
            return previous_result(connection, task, request_digest, int(time.time()), log_failure)
        usage = audit_usage(reply.usage, reply=reply, reference=reference, diagnostic=diagnostic)
        if output is None:
            connection.execute(
                "UPDATE ai_tasks SET state = ?, provider_id = ?, usage = ?, cost = ? WHERE user_id = ? AND task_id = ?",
                ("output_truncated" if truncated else "output_invalid", provider_reference(reply), usage, cost, user_id, data.task_id),
            )
        else:
            charge_task(connection, task, cost)
            connection.execute(
                "UPDATE ai_tasks SET state = 'completed', provider_id = ?, usage = ?, output = ?, cost = ? WHERE user_id = ? AND task_id = ?",
                (provider_reference(reply), usage, json_text(output) if not retired else None, cost, user_id, data.task_id),
            )
            if not retired:
                return task_response(connection, user_id, output, cost)
    if retired:
        raise activity_reset_error()
    raise invalid_output_error(data.kind, truncated, reference)
