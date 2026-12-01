import json
import os
import re
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation, ROUND_CEILING
from urllib.parse import urlsplit

import httpx

from ..api.errors import ApiError

BASIC_MODELS = {"gpt-6-luna", "deepseek-v4-flash"}
PREMIUM_MODELS = {"deepseek-v4-pro"}
DEFAULT_OUTPUT_LIMIT = 8192


class UncertainCall(Exception):
    def __init__(self, reason, http_status=None, reply=None):
        super().__init__(reason)
        self.http_status = http_status
        self.reply = reply


class ProviderHttpError(ApiError):
    def __init__(self, code, message, http_status, retryable=False, diagnostic=None):
        super().__init__(503, code, message, retryable)
        self.http_status = http_status
        self.diagnostic = diagnostic


class UnknownUsage(ValueError):
    pass


def token_count(usage, key):
    count = usage.get(key)
    if type(count) is not int or not 0 <= count <= 10_000_000:
        raise UnknownUsage(key)
    return count


@dataclass(frozen=True)
class Price:
    input: Decimal
    output: Decimal
    cached_input: Decimal | None = None

    @classmethod
    def parse(cls, price):
        if not isinstance(price, dict) or set(price) - {"input", "output", "cachedInput"}:
            raise ValueError("模型费率须配置 input 和 output，缓存费率使用 cachedInput")
        try:
            rates = [Decimal(str(price[key])) for key in ("input", "output")]
            discounted = Decimal(str(price["cachedInput"])) if "cachedInput" in price else None
            if any(not value.is_finite() or not 0 <= value <= 10_000 for value in (*rates, discounted or Decimal(0))):
                raise ValueError()
        except (InvalidOperation, KeyError, ValueError) as error:
            raise ValueError("模型费率须为已核对的人民币元/百万 token") from error
        return cls(*rates, discounted)

    def snapshot(self):
        return {"input": str(self.input), "output": str(self.output), "cachedInput": str(self.cached_input) if self.cached_input is not None else None}

    def maximum(self, messages, output_limit):
        # UTF-8 字节上界和额外消息开销用于保守预留。费用仍按实际 token 结算。
        prompt_bound = 512 + sum(32 + len(message["content"].encode()) for message in messages)
        return round_up(prompt_bound * max(self.input, self.cached_input or 0) + output_limit * self.output)

    def cost(self, usage):
        if not isinstance(usage, dict):
            raise UnknownUsage("usage")
        prompt = token_count(usage, "prompt_tokens")
        completion = token_count(usage, "completion_tokens")
        if "total_tokens" in usage and token_count(usage, "total_tokens") != prompt + completion:
            raise UnknownUsage("total_tokens")
        if self.cached_input == self.input:
            return round_up(prompt * self.input + completion * self.output)

        cached_counts = []
        if isinstance(usage.get("prompt_tokens_details"), dict) and "cached_tokens" in usage["prompt_tokens_details"]:
            cached_counts.append(token_count(usage["prompt_tokens_details"], "cached_tokens"))
        if "prompt_cache_hit_tokens" in usage or "prompt_cache_miss_tokens" in usage:
            hit = token_count(usage, "prompt_cache_hit_tokens")
            if hit + token_count(usage, "prompt_cache_miss_tokens") != prompt:
                raise UnknownUsage("cache usage")
            cached_counts.append(hit)
        if len(set(cached_counts)) > 1 or (not cached_counts and self.cached_input is not None):
            raise UnknownUsage("cache usage")
        cached = cached_counts[0] if cached_counts else 0
        if cached > prompt or (cached > 0 and self.cached_input is None):
            raise UnknownUsage("cache usage")
        return round_up((prompt - cached) * self.input + cached * (self.cached_input or 0) + completion * self.output)


def round_up(value):
    # 费率以元/百万 token 计。乘上 token 数后直接得到整数微元的未舍入值。
    return int(value.to_integral_value(rounding=ROUND_CEILING))


@dataclass(frozen=True)
class Completion:
    content: object
    usage: object
    provider_id: str | None
    model: str | None
    finish_reason: str | None = None
    http_status: int | None = None


def read_completion(payload, status):
    choices = payload.get("choices")
    first = choices[0] if isinstance(choices, list) and choices else None
    finish_reason = first.get("finish_reason") if isinstance(first, dict) else None
    message = first.get("message") if isinstance(first, dict) else None
    content = message.get("content") if isinstance(message, dict) else None
    provider_id = payload.get("id")
    model_id = payload.get("model")
    return Completion(
        content, payload.get("usage"),
        provider_id[:256] if isinstance(provider_id, str) else None,
        model_id if isinstance(model_id, str) else None,
        finish_reason if isinstance(finish_reason, str) else None,
        status,
    )


def http_error_diagnostic(payload):
    error = payload.get("error") if isinstance(payload, dict) else None
    if not isinstance(error, dict):
        return {}
    detail = {}
    if error.get("param") in ("model", "reasoning_effort", "max_tokens", "max_completion_tokens", "response_format"):
        detail["param"] = error["param"]
    if error.get("code") in ("unsupported_value", "invalid_request_error", "invalid_parameter", "invalid_argument", "insufficient_quota", "model_not_found"):
        detail["code"] = error["code"]
    return detail


class Agicto:
    def __init__(self, base_url, api_key, models, prices, output_limit, output_field, reasoning_efforts=None):
        endpoint = urlsplit(base_url)
        if endpoint.scheme != "https" or not endpoint.hostname or endpoint.username or endpoint.password or endpoint.query or endpoint.fragment:
            raise ValueError("FITNESS_AGICTO_BASE_URL 须使用 HTTPS API 地址")
        self.endpoint = base_url.rstrip("/") + "/chat/completions"
        self.api_key = api_key
        self.models = models
        self.prices = prices
        self.output_limit = output_limit
        self.output_field = output_field
        self.reasoning_efforts = reasoning_efforts or {}

    @property
    def coach_mode(self):
        return "live" if any(model in self.prices for model in self.models.values()) else "unavailable"

    def complete(self, model, messages, kind, context):
        request_body = {"model": model, "messages": messages, self.output_field: self.output_limit, "stream": False}
        reasoning_effort = self.reasoning_efforts.get(model)
        if reasoning_effort:
            request_body["reasoning_effort"] = reasoning_effort
        try:
            with httpx.Client(timeout=httpx.Timeout(65, connect=5), trust_env=False, follow_redirects=False) as client:
                response = client.post(
                    self.endpoint,
                    headers={"Authorization": f"Bearer {self.api_key}"},
                    json=request_body,
                )
        except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout) as error:
            raise ApiError(503, "AI_PROVIDER_UNAVAILABLE", "暂时无法连接模型，可沿用原任务重试。", True) from error
        except httpx.HTTPError as error:
            raise UncertainCall("provider response interrupted") from error

        try:
            payload = response.json()
        except ValueError:
            payload = None
        status = response.status_code
        if status != 200:
            if isinstance(payload, dict) and isinstance(payload.get("usage"), dict) and payload["usage"]:
                raise UncertainCall(f"provider returned HTTP {status} with usage", status, read_completion(payload, status))
            diagnostic = http_error_diagnostic(payload)
            if status == 429:
                raise ProviderHttpError("AI_PROVIDER_UNAVAILABLE", "模型暂时繁忙，可沿用原任务重试。", status, True, diagnostic)
            if status in {401, 403, 404}:
                raise ProviderHttpError("AI_NOT_CONFIGURED", "模型服务的访问配置尚未就绪。", status, diagnostic=diagnostic)
            if status in {400, 413, 422}:
                raise ProviderHttpError("AI_PROVIDER_REJECTED", "模型服务未接受该请求。", status, diagnostic=diagnostic)
            raise UncertainCall(f"provider returned HTTP {status}", status)
        if not isinstance(payload, dict):
            raise UncertainCall("provider response was not a JSON object", status)
        return read_completion(payload, status)


class LocalCoach:
    coach_mode = "fixed"
    models = {"basic": "local-basic", "premium": "local-premium"}
    prices = {name: Price(Decimal("1"), Decimal("2")) for name in models.values()}
    output_limit = 4096

    def complete(self, model, messages, kind, context):
        nutrition = {
            "ranges": {"kcal": [2250, 2450], "protein": [110, 130], "carbs": [240, 300], "fat": [65, 80]},
            "explanation": "本机演练使用的固定营养目标。",
        }
        training = {
            "plan": {"name": "本机双日训练草案", "days": [
                {"title": "上肢训练", "type": "train", "exercises": [{
                    "id": "bench", "name": "卧推", "sets": 3, "repsMin": 8, "repsMax": 10, "weightKg": 42.5,
                    "restSeconds": 120, "progression": "各组达到 10 次并保持动作控制后，再确认是否小幅加重。",
                }]},
                {"title": "休息", "type": "rest", "exercises": []},
            ]},
            "rationale": "本机演练草案，可确认重量后采纳。",
            "evidence": ["演练使用固定组次与间歇。"],
        }
        meal = self.meal(context.get("meal", {}))
        output = {"plan": training, "review": training, "nutrition": nutrition, "meal": meal}[kind]
        return Completion(json.dumps(output, ensure_ascii=False), {"prompt_tokens": 120, "completion_tokens": 80}, "local", model)

    def meal(self, context):
        answered = bool(context.get("answers"))
        known = any("500" in row.get("note", "") for row in context.get("rows", []))
        questions = [] if answered or known else [
            {"id": "portion", "prompt": "主要食物的份量接近哪一项？", "options": ["半份", "一份", "不清楚"]},
        ]
        return {
            "ranges": {"kcal": [350, 550], "protein": [18, 30], "carbs": [40, 70], "fat": [10, 22]},
            "questions": questions,
            "assumptions": ["本机演练使用固定区间。"],
        }


def coaching_provider(local):
    if local:
        return LocalCoach()
    api_key = os.getenv("FITNESS_AGICTO_API_KEY")
    raw_prices = os.getenv("FITNESS_AGICTO_PRICES_JSON")
    if not api_key or not raw_prices:
        return None
    models = {
        "basic": os.getenv("FITNESS_AGICTO_BASIC_MODEL", "gpt-6-luna"),
        "premium": os.getenv("FITNESS_AGICTO_PREMIUM_MODEL", "deepseek-v4-pro"),
    }
    if models["basic"] not in BASIC_MODELS or models["premium"] not in PREMIUM_MODELS:
        raise ValueError("AGICTO 模型必须在所属档位的已核对清单内")
    prices = json.loads(raw_prices, parse_float=Decimal, parse_int=Decimal)
    if not isinstance(prices, dict) or not prices:
        raise ValueError("FITNESS_AGICTO_PRICES_JSON 须按模型配置实际费率")
    limit = int(os.getenv("FITNESS_AGICTO_OUTPUT_LIMIT", str(DEFAULT_OUTPUT_LIMIT)))
    output_field = os.getenv("FITNESS_AGICTO_OUTPUT_FIELD", "max_tokens")
    reasoning_efforts = {
        models["basic"]: os.getenv("FITNESS_AGICTO_BASIC_REASONING_EFFORT", "low").strip(),
        models["premium"]: os.getenv("FITNESS_AGICTO_PREMIUM_REASONING_EFFORT", "low").strip(),
    }
    if (
        not 256 <= limit <= 16_384 or output_field not in {"max_tokens", "max_completion_tokens"}
        or any(effort not in {"", "none", "minimal", "low", "medium", "high", "xhigh", "max"} for effort in reasoning_efforts.values())
    ):
        raise ValueError("AGICTO 输出限制配置无效")
    return Agicto(
        os.getenv("FITNESS_AGICTO_BASE_URL", "https://api.agicto.cn/v1"), api_key, models,
        {model: Price.parse(price) for model, price in prices.items()}, limit, output_field, reasoning_efforts,
    )


def completion_output(value):
    if not isinstance(value, str) or len(value.encode()) > 140_000:
        raise ValueError("completion content")
    value = value.strip()
    fenced = re.fullmatch(r"```(?:json)?\s*(.*?)\s*```", value, re.DOTALL | re.IGNORECASE)
    return json.loads(fenced.group(1) if fenced else value)
