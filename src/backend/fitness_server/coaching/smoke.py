"""Run the coaching routes with synthetic account data and an optional bounded live provider."""

import argparse
import json
import os
import re
import socket
import sys
from collections import Counter
from contextlib import ExitStack
from decimal import Decimal, InvalidOperation
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock
from urllib.parse import urlsplit
from uuid import uuid4

import uvicorn
from fastapi.testclient import TestClient
from pydantic import ValidationError

from ..api.errors import ApiError
from ..app import create_app
from ..billing.ledger import MICROS_PER_YUAN
from ..settings import Settings
from .models import AiTask
from .providers import LocalCoach, UncertainCall, coaching_provider
from .routes import audit_usage, input_signature, meaningful_output

API_PREFIX = "/api/v1"
AGICTO_ENDPOINT = "https://api.agicto.cn/v1/chat/completions"
QA_PHONE = "+8619800000001"
CASES = ("plan", "nutrition", "review", "meal")
STAGE_KIND = {"plan": "plan", "nutrition": "nutrition", "review": "review", "meal_initial": "meal", "meal_clarified": "meal"}
FIXTURES = Path(__file__).resolve().parents[4] / "contracts" / "api" / "coaching-cases.json"


class SmokeFailure(Exception):
    pass


class SmokeHttpError(SmokeFailure):
    def __init__(self, method, path, status, code):
        super().__init__(f"{method} {path} 返回 HTTP {status} {code}")
        self.code = code


class StageNeedsReview(SmokeFailure):
    def __init__(self, stage, reason):
        super().__init__(f"{stage} 待核（{reason}）")
        self.stage = stage
        self.reason = reason


def require(condition, message):
    if not condition:
        raise SmokeFailure(message)


def report(data):
    print(json.dumps(data, ensure_ascii=False), flush=True)


def micros(cny):
    amount = Decimal(str(cny)) * MICROS_PER_YUAN
    if not amount.is_finite() or amount < 0 or amount != amount.to_integral_value():
        raise ValueError("金额须为不超过六位小数的非负人民币元")
    return int(amount)


def output_diagnostic(kind, reply, context):
    if reply.finish_reason == "length":
        return {"result": "truncated"}
    try:
        meaningful_output(kind, reply.content, context)
    except json.JSONDecodeError as error:
        return {"result": "invalid_json", "line": error.lineno, "column": error.colno}
    except ValidationError as error:
        issues = error.errors(include_url=False, include_context=False, include_input=False)
        return {"result": "invalid_schema", "errorTypes": sorted({issue["type"] for issue in issues})}
    except ValueError:
        return {"result": "invalid_content"}
    return {"result": "valid"}


class BudgetedCoach:
    def __init__(self, provider, *, max_calls, max_cost, audit=None):
        self.provider = provider
        self.models = provider.models
        self.prices = provider.prices
        self.output_limit = provider.output_limit
        self.max_calls = max_calls
        self.max_cost = max_cost
        self.audit = audit
        self.calls = 0
        self.reserved = 0
        self.lock = Lock()
        self.stage = None
        self.started_cases = {}
        self.attempted_cases = set()
        self.passed_cases = set()
        self.unlabelled_attempts = Counter()

    @property
    def limits(self):
        return {"maxCalls": self.max_calls, "maxCostMicros": self.max_cost, "maxOutputTokens": self.output_limit}

    @property
    def coach_mode(self):
        return self.provider.coach_mode

    def restore(self):
        records = [json.loads(line) for line in self.audit]
        require(records and all(isinstance(record, dict) for record in records), "预算日志为空或格式不正确")
        limit = records[0]
        require(limit.get("event") == "limit" and limit.get("maxCalls") == self.max_calls and limit.get("maxCostMicros") == self.max_cost,
                "恢复验收须沿用原定费用及调用次数上限")
        for record in records[1:]:
            event, stage = record.get("event"), record.get("case")
            if event == "case_started" and stage in STAGE_KIND:
                self.started_cases[stage] = record["taskId"]
            if event == "case_passed" and stage in STAGE_KIND:
                self.passed_cases.add(stage)
            if event != "attempt":
                continue
            amount, kind = record.get("reservedMicros"), record.get("kind")
            require(record.get("number") == self.calls + 1 and type(amount) is int and amount >= 0 and kind in CASES,
                    "预算日志的调用记录不完整")
            self.calls += 1
            self.reserved += amount
            if "case" not in record:
                self.unlabelled_attempts[kind] += 1
            elif stage is not None:
                require(STAGE_KIND.get(stage) == kind, "模型调用与验收阶段不匹配")
                self.attempted_cases.add(stage)
        require(self.calls <= self.max_calls and self.reserved <= self.max_cost, "预算日志超出本轮授权上限")
        self.audit.seek(0, os.SEEK_END)

    def log(self, payload):
        if self.audit is not None:
            self.audit.write(json.dumps(payload, ensure_ascii=False) + "\n")
            self.audit.flush()
            os.fsync(self.audit.fileno())

    def complete(self, model, messages, kind, context):
        maximum = self.prices[model].maximum(messages, self.output_limit)
        with self.lock:
            if self.calls >= self.max_calls or self.reserved + maximum > self.max_cost:
                raise ApiError(429, "QA_BUDGET_LIMIT", "本轮模型验收已达到调用或费用预估上限。")
            self.calls += 1
            self.reserved += maximum
            number = self.calls
            self.log({"event": "attempt", "number": number, "kind": kind, "case": self.stage, "model": model, "reservedMicros": maximum})
            if self.stage is not None:
                self.attempted_cases.add(self.stage)

        try:
            reply = self.provider.complete(model, messages, kind, context)
        except (ApiError, UncertainCall) as error:
            with self.lock:
                record = {"event": "provider_error", "number": number, "code": getattr(error, "code", "UNCERTAIN_CALL"),
                          "httpStatus": getattr(error, "http_status", None)}
                if isinstance(error, UncertainCall) and error.reply is not None:
                    record["usage"] = json.loads(audit_usage(error.reply.usage, reply=error.reply))
                if getattr(error, "diagnostic", None):
                    record["diagnostic"] = error.diagnostic
                self.log(record)
            raise
        with self.lock:
            provider_id = reply.provider_id
            if not provider_id or not re.fullmatch(r"[a-zA-Z0-9_.:-]{1,128}", provider_id):
                provider_id = None
            self.log({"event": "provider_reply", "number": number, "providerId": provider_id,
                      "usage": json.loads(audit_usage(reply.usage, reply=reply)),
                      "json": output_diagnostic(kind, reply, context)})
        return reply


class SmokeSession:
    def __init__(self, client, database, budget, mode):
        self.client = client
        self.database = database
        self.budget = budget
        self.mode = mode
        self.fixture = json.loads(FIXTURES.read_text(encoding="utf-8"))
        self.owner, self.auth = self.login()
        self.replacement, self.second_auth = self.login()
        require(self.owner == self.replacement, "换机登录未返回原账号")

    def request(self, method, path, body=None, *, auth=None, status=200):
        response = self.client.request(method, API_PREFIX + path, json=body, headers=auth)
        payload = response.json()
        if response.status_code != status:
            code = payload.get("code", "") if isinstance(payload, dict) else ""
            if not isinstance(code, str) or not re.fullmatch(r"[A-Z0-9_]{1,64}", code):
                code = "INVALID_RESPONSE"
            raise SmokeHttpError(method, path, response.status_code, code)
        return payload

    def login(self):
        challenge = self.request("POST", "/auth/sms", {"phone": QA_PHONE})
        session = self.request("POST", "/auth/verify", {"phone": QA_PHONE, "requestId": challenge["requestId"], "code": challenge["devCode"]})
        return session["userId"], {"Authorization": f"Bearer {session['token']}"}

    @staticmethod
    def mutation(kind, record_id, data, version=0):
        return {"operationId": str(uuid4()), "kind": kind, "id": record_id, "data": data, "baseVersion": version, "deleted": False}

    def sync(self, *mutations):
        response = self.request("POST", "/sync", {"mutations": mutations}, auth=self.auth)
        require(all(item["status"] == "applied" for item in response["results"]), "合成记录同步发生冲突")

    def records(self, auth=None):
        records = self.request("GET", "/records", auth=auth or self.auth)["records"]
        return {(record["kind"], record["id"]): record for record in records if not record["deleted"]}

    def wallet(self, auth=None):
        return self.request("GET", "/wallet", auth=auth or self.auth)

    def bootstrap(self, resume=False):
        if not resume or not self.records():
            changes = [self.mutation("profile", "main", self.fixture["profile"])]
            changes += [self.mutation("measurement", row["date"], row) for row in self.fixture["measurements"]]
            changes += [self.mutation("workout", row["id"], {key: value for key, value in row.items() if key != "id"}) for row in self.fixture["workouts"]]
            self.sync(*changes)
        if not resume:
            require(self.wallet()["paidCny"] == 0, "隔离账本非空")
        require(self.request("GET", "/wallet/products", auth=self.auth) == {"products": []}, "隔离实例启用了支付")
        with self.database.write() as connection:
            connection.execute("INSERT OR IGNORE INTO wallet_ledger VALUES (?, 'qa_fixture', 'isolated_credit', 'paid', '', ?)",
                               (self.owner, self.budget.max_cost))

    def prior_task(self, label, body):
        kind = body["kind"]
        digest, _ = input_signature(AiTask.model_validate(body))
        attempted = label in self.budget.attempted_cases or self.budget.unlabelled_attempts[kind] > 0
        with self.database.write() as connection:
            row = connection.execute(
                "SELECT task_id, state FROM ai_tasks WHERE user_id = ? AND kind = ? AND tier = ? AND request_digest = ? "
                "ORDER BY (state = 'completed') DESC, started_at LIMIT 1",
                (self.owner, kind, body["tier"], digest),
            ).fetchone()
            if row and row["state"] == "completed":
                if label not in self.budget.attempted_cases and self.budget.unlabelled_attempts[kind]:
                    self.budget.unlabelled_attempts[kind] -= 1
                return row["task_id"]
            if row and row["state"] == "running" and not attempted and label not in self.budget.passed_cases:
                if self.budget.started_cases.get(label) == row["task_id"]:
                    # The provider fsyncs its attempt before sending. This reserved task never reached that point.
                    connection.execute("DELETE FROM ai_tasks WHERE user_id = ? AND task_id = ?", (self.owner, row["task_id"]))
                    return None
            if row or attempted or label in self.budget.passed_cases:
                reason = row["state"] if row else "missing_confirmed_result"
                raise StageNeedsReview(label, reason)
        return None

    def task(self, kind, tier, user_input, *, stage=None):
        label = stage or kind
        body = {"taskId": str(uuid4()), "kind": kind, "tier": tier, "input": user_input}
        prior = self.prior_task(label, body)
        if prior is not None:
            body["taskId"] = prior
        before = self.wallet()
        external_before = self.budget.calls
        if prior is None:
            self.budget.started_cases[label] = body["taskId"]
            self.budget.log({"event": "case_started", "case": label, "taskId": body["taskId"]})
            self.budget.stage = label
        try:
            result = self.request("POST", "/ai/tasks", body, auth=self.auth)
        except SmokeHttpError as error:
            if error.code in {"AI_USAGE_PENDING", "AI_TASK_IN_PROGRESS"}:
                raise StageNeedsReview(label, error.code) from error
            raise
        finally:
            self.budget.stage = None
        expected_calls = external_before + int(prior is None)
        require(self.budget.calls == expected_calls, f"{label} 模型调用数不符预期")
        repeat = self.request("POST", "/ai/tasks", body, auth=self.second_auth)
        require(repeat == result and self.budget.calls == expected_calls, f"{label} 换机重放未复用原结果")
        after = self.wallet(self.second_auth)
        require(after == result["wallet"], f"{label} 响应钱包与实时账本不同")
        bucket = "giftCny" if tier == "basic" else "paidCny"
        other = "paidCny" if tier == "basic" else "giftCny"
        debit = micros(result["costCny"]) if prior is None else 0
        require(micros(before[bucket]) - micros(after[bucket]) == debit and after[other] == before[other],
                f"{label} 从错误的额度扣费")
        recorded = {"case": label, "mode": self.mode, "tier": tier, "model": self.budget.models[tier],
                    "costCny": result["costCny"], "replayed": True, "status": "restored" if prior else "passed"}
        if label not in self.budget.passed_cases:
            self.budget.log({"event": "case_passed", "taskId": body["taskId"], **recorded})
            self.budget.passed_cases.add(label)
        report(recorded)
        return result["output"]

    def plan(self):
        record = ("plan", "smoke-plan")
        original = self.records().get(record)
        output = self.task("plan", "basic", self.fixture["equipmentAndSchedule"])
        require(self.records().get(record) == original, "计划草案已被自动保存")
        as_of = next(case["asOf"] for case in self.fixture["cases"] if case["kind"] == "plan")
        plan = {**output["plan"], "startDate": as_of, "scheduledDate": as_of, "cursor": 0, "active": True}
        if original is None:
            self.sync(self.mutation(*record, plan))
        require(self.records(self.second_auth)[record]["data"] == plan, "采纳计划后换机未恢复草案内容")

    def nutrition(self):
        case = next(case for case in self.fixture["cases"] if case["kind"] == "nutrition")
        original = self.records()[("profile", "main")]
        output = self.task("nutrition", "basic", case["input"])
        require(self.records()[("profile", "main")] == original, "营养草案已自动覆盖个人资料")
        profile = {**original["data"], "nutritionTarget": output}
        if profile != original["data"]:
            self.sync(self.mutation("profile", "main", profile, original["version"]))
        require(self.records(self.second_auth)[("profile", "main")]["data"] == profile, "采纳营养目标后换机未恢复内容")

    def review(self):
        case = next(case for case in self.fixture["cases"] if case["id"] == "review-progression")
        historical = self.records()[("workout", case["input"]["workoutId"])]
        self.task("review", "premium", case["input"])
        require(self.records(self.second_auth)[("workout", historical["id"])] == historical, "复盘更改了已完成训练实绩")

    def meal(self):
        case = next(case for case in self.fixture["cases"] if case["id"] == "meal-unknown-portions")
        meal = case["input"]
        record = ("meal", meal["mealId"])
        stored = {**meal, "date": case["asOf"], "status": "pending"}
        current = self.records().get(record)
        if current is None:
            self.sync(self.mutation(*record, stored))
            current = self.records()[record]
        require(all(current["data"].get(field) == stored[field] for field in ("mealType", "rows", "date")), "验收餐食内容已改变")
        first = self.task("meal", "basic", meal, stage="meal_initial")
        require(bool(first["questions"]), "份量缺失用例没有返回澄清问题")
        answers = {question["id"]: case["clarificationAnswer"] for question in first["questions"]}
        revised = {**meal, "revision": 2, "answers": answers}
        if current["data"]["revision"] == 1:
            self.sync(self.mutation(*record, {**stored, **revised}, current["version"]))
            current = self.records()[record]
        require(current["data"]["revision"] == 2 and current["data"].get("answers") == answers, "已保存的验收澄清内容不同")
        result = self.task("meal", "basic", revised, stage="meal_clarified")
        require(not result["questions"], "集中回答后仍要求补问")
        require(all(result["ranges"][name][0] <= lower <= upper <= result["ranges"][name][1]
                    for name, (lower, upper) in first["ranges"].items()), "均答不清楚时，澄清结果没有覆盖初估")
        completed = {**stored, **revised, "estimate": result, "status": "estimated"}
        if current["data"] != completed:
            self.sync(self.mutation(*record, completed, current["version"]))
        require(self.records(self.second_auth)[record]["data"]["estimate"] == result, "修订的估餐结果未同步")

    def run_cases(self, cases):
        incomplete = False
        for case in cases:
            try:
                getattr(self, case)()
            except StageNeedsReview as error:
                incomplete = True
                report({"case": error.stage, "status": "needs_review", "reason": error.reason})
                if error.stage == "meal_initial":
                    attempted = ("meal_clarified" in self.budget.attempted_cases or "meal_clarified" in self.budget.passed_cases
                                 or self.budget.unlabelled_attempts["meal"] > 1)
                    report({"case": "meal_clarified", "status": "needs_review" if attempted else "not_run",
                            "reason": "blocked_by_initial"})
            except SmokeFailure as error:
                incomplete = True
                report({"case": case, "status": "failed", "reason": str(error)})
        require(not incomplete, "验收有失败或待核阶段")


def loopback_origin(value):
    url = urlsplit(value)
    if (url.scheme not in {"http", "https"} or url.hostname not in {"127.0.0.1", "localhost", "::1"}
        or url.username or url.password or url.path or url.query or url.fragment):
        raise argparse.ArgumentTypeError("只允许环回浏览器来源")
    return value


def lock_audit(audit):
    if os.name == "nt":
        import msvcrt

        msvcrt.locking(audit.fileno(), msvcrt.LK_NBLCK, 1)
    else:
        import fcntl

        fcntl.flock(audit.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)


def arguments():
    parser = argparse.ArgumentParser(description="在临时账号与数据库中验收教练 API")
    parser.add_argument("--live", action="store_true", help="显式启用真实 AGICTO 调用")
    parser.add_argument("--run-dir", type=Path, help="本轮验收独占的目录")
    parser.add_argument("--resume", action="store_true", help="从原验收目录继续，沿用原预算与已记录的保守预留")
    parser.add_argument("--max-calls", type=int)
    parser.add_argument("--max-cny")
    parser.add_argument("--max-output-tokens", type=int)
    parser.add_argument("--case", choices=CASES, action="append")
    parser.add_argument("--serve", type=int, metavar="PORT", help="脚本后继续用同一账本与预算服务环回 UI")
    parser.add_argument("--serve-only", action="store_true", help="仅准备合成资料并启动 UI 验收服务")
    parser.add_argument("--origin", type=loopback_origin, action="append", default=[])
    args = parser.parse_args()
    if args.serve is not None and (not args.live or args.serve == 8000 or not 1024 <= args.serve <= 65_535):
        parser.error("UI 验收须显式启用真实模式并选择 8000 以外的环回端口")
    if (args.serve_only and (not args.serve or args.case)) or (args.origin and not args.serve):
        parser.error("--serve-only 与 --origin 适用于独立 UI 验收服务")
    if args.live:
        if args.run_dir is None or args.max_calls is None or args.max_cny is None or args.max_output_tokens is None:
            parser.error("真实验收须明确指定空目录、授权调用数、人民币预算及输出 token 上限")
        try:
            args.max_cost = micros(args.max_cny)
        except (ValueError, InvalidOperation):
            parser.error("--max-cny 须为有限的人民币金额，最多六位小数")
        if args.max_calls <= 0 or args.max_cost <= 0 or not 256 <= args.max_output_tokens <= 16_384:
            parser.error("调用数和费用预算须为正，输出限制须为 256 至 16384 token")
    elif args.resume or any(value is not None for value in (args.run_dir, args.max_calls, args.max_cny, args.max_output_tokens)):
        parser.error("目录及授权上限仅用于显式真实验收")
    return args


def run(args):
    with ExitStack() as scope:
        listener = scope.enter_context(socket.create_server(("127.0.0.1", args.serve))) if args.serve else None
        if args.live:
            provider = coaching_provider(local=False)
            require(provider is not None and provider.endpoint == AGICTO_ENDPOINT, "真实验收需要官方 AGICTO 地址、凭据与已核对费率")
            require(all(model in provider.prices for model in provider.models.values()), "基础档和高级档均须有实际费率配置")
            provider.output_limit = args.max_output_tokens
            folder = args.run_dir.resolve()
            audit_path = folder / "attempts.jsonl"
            flags = os.O_RDWR | getattr(os, "O_NOFOLLOW", 0)
            if args.resume:
                require((folder / "smoke.sqlite3").is_file() and not audit_path.is_symlink(), "恢复须使用原隔离数据库及预算日志")
            else:
                require(folder.is_dir() and not any(folder.iterdir()), "验收目录须为空。已有记录的目录不得用于重置本轮预算")
                flags |= os.O_CREAT | os.O_EXCL
            descriptor = os.open(audit_path, flags, 0o600)
            audit = scope.enter_context(os.fdopen(descriptor, "r+", encoding="utf-8"))
            try:
                lock_audit(audit)
            except OSError as error:
                raise SmokeFailure("该验收目录已有运行中的进程") from error
            budget = BudgetedCoach(provider, max_calls=args.max_calls, max_cost=args.max_cost, audit=audit)
            if args.resume:
                budget.restore()
                budget.log({"event": "resume", **budget.limits})
            else:
                budget.log({"event": "limit", **budget.limits})
        else:
            folder = Path(scope.enter_context(TemporaryDirectory(prefix="fitness-coach-smoke-")))
            budget = BudgetedCoach(LocalCoach(), max_calls=5, max_cost=MICROS_PER_YUAN)

        settings = Settings("test", folder / "smoke.sqlite3", frozenset({QA_PHONE}), tuple(args.origin))
        app = create_app(settings, live_qa_provider=budget if args.live else None)
        mode = "live-agicto" if args.live else "local"
        report({"mode": mode, "models": budget.models})
        try:
            with TestClient(app, client=("127.0.0.1", 5030)) as client:
                if not args.live:
                    app.state.coaching = budget
                smoke = SmokeSession(client, app.state.database, budget, mode)
                smoke.bootstrap(resume=args.resume)
                if not args.serve_only:
                    smoke.run_cases(dict.fromkeys(args.case or CASES))
        finally:
            report({"calls": budget.calls, "reservedCny": budget.reserved / MICROS_PER_YUAN, "maxCny": budget.max_cost / MICROS_PER_YUAN})
        if listener:
            report({"serve": f"http://127.0.0.1:{args.serve}/api/v1", "liveModelQa": True})
            config = uvicorn.Config(app, host="127.0.0.1", port=args.serve, proxy_headers=False, access_log=False)
            uvicorn.Server(config).run(sockets=[listener])


def main():
    args = arguments()
    try:
        run(args)
    except SmokeFailure as error:
        print(str(error), file=sys.stderr)
        return 1
    except (OSError, ValueError, KeyError, TypeError) as error:
        print(f"验收启动或接口格式异常（{type(error).__name__}）", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
