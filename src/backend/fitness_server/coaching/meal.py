import re
import unicodedata

from pydantic import ValidationError

from ..api.errors import ApiError
from .models import MealInput


NUTRIENT_FIELDS = {
    "kcal": ("calories", "caloriesKcal", "energy", "energyKcal", "热量", "热量千卡"),
    "protein": ("proteinG", "proteinGrams", "蛋白质"),
    "carbs": ("carbsG", "carbsGrams", "carbohydrates", "carbohydratesG", "carbohydrateG", "碳水", "碳水化合物"),
    "fat": ("fatG", "fatGrams", "fats", "fatsG", "脂肪"),
}
NUMBER = r"[0-9]{1,6}(?:\.[0-9]+)?"
IDENTIFIER = re.compile(r"[a-zA-Z0-9_.:-]{1,128}")
UNKNOWN = r"(?:不清楚|不确定|不知道|未称重|没留意|无法确认|无法确定|无法判断)"
TYPICAL = r"(?:按|用)(?:常见|普通|一般|典型)(?:(?:情况|份量|分量|值|水平|食物|份)(?:粗?估(?:算|计)?)?|(?:粗)?估(?:算|计)?)"
UNKNOWN_OPTION = re.compile(rf"(?:{UNKNOWN}(?:[、,，/（(]*{TYPICAL}[）)]*)?|{TYPICAL})[。.!！]?")


def is_unknown_answer(value):
    return isinstance(value, str) and UNKNOWN_OPTION.fullmatch(
        re.sub(r"\s+", "", unicodedata.normalize("NFKC", value)),
    ) is not None


def check_meal_confirmation(meal, saved):
    def confirmation_required():
        return ApiError(409, "MEAL_CONFIRMATION_REQUIRED", "请在餐食记录中核对并确认估算。")

    status = saved.get("status")
    confirmed_status = status in ("confirmed_pending", "confirmed_quota")
    if status == "awaiting_confirmation" or (confirmed_status and meal.confirmation is None):
        raise confirmation_required()
    if meal.confirmation is None and "confirmation" not in saved:
        return  # Previously installed clients keep their existing request contract.
    if meal.confirmation is None or (not confirmed_status and status not in ("pending", "quota")):
        raise confirmation_required()
    try:
        recorded = MealInput.model_validate({
            "mealId": meal.meal_id, "revision": saved.get("revision"), "mealType": saved.get("mealType"),
            "rows": saved.get("rows"), "confirmation": saved.get("confirmation"),
        })
    except ValidationError as error:
        raise confirmation_required() from error
    if meal != recorded:
        raise confirmation_required()


def field_key(value):
    return re.sub(r"[_\-\s]", "", value.casefold())


def fields(value):
    return {field_key(key): item for key, item in value.items()}


def first_field(data, *names):
    return next((data[field_key(name)] for name in names if field_key(name) in data), None)


def normalize_interval(value, nutrient):
    unit = r"(?:kcal|千卡|大卡)" if nutrient == "kcal" else r"(?:g|grams?|克)"
    if isinstance(value, dict):
        data = fields(value)
        supplied_unit = data.get("unit")
        if supplied_unit is not None and (not isinstance(supplied_unit, str) or not re.fullmatch(unit, supplied_unit.strip(), re.I)):
            return value
        value = [first_field(data, "min", "low", "lower"), first_field(data, "max", "high", "upper")]
    elif isinstance(value, str):
        match = re.fullmatch(rf"({NUMBER})\s*{unit}?\s*(?:-|–|—|~|至|到)\s*({NUMBER})\s*{unit}?", value.strip(), re.I)
        if match:
            value = list(match.groups())

    if not isinstance(value, list):
        return value
    result = []
    for item in value:
        match = re.fullmatch(rf"({NUMBER})\s*{unit}?", item.strip(), re.I) if isinstance(item, str) else None
        result.append(float(match[1]) if match else item)
    if len(result) == 2 and all(type(item) in (int, float) for item in result) and result[0] > result[1]:
        result.reverse()
    return result


def normalize_options(value):
    if not isinstance(value, list):
        return value
    options = []
    for item in value:
        if isinstance(item, dict):
            item = first_field(fields(item), "label", "text", "value")
        if isinstance(item, str) and item.strip() and not is_unknown_answer(item):
            options.append(item.strip())
    return [*list(dict.fromkeys(options))[:3], "不清楚"]


def normalize_questions(value):
    if value is None:
        return []
    if isinstance(value, dict):
        value = [value]
    if not isinstance(value, list):
        return value
    seen = set()
    result = []
    for index, item in enumerate(value[:8], start=1):
        if not isinstance(item, dict):
            result.append(item)
            continue
        data = fields(item)
        identifier = first_field(data, "id", "key", "questionId")
        if not isinstance(identifier, str) or not IDENTIFIER.fullmatch(identifier) or identifier in seen:
            identifier = f"meal-q{index}"
            while identifier in seen:
                identifier += "-x"
        seen.add(identifier)
        result.append({
            "id": identifier,
            "prompt": first_field(data, "prompt", "question", "text", "label"),
            "options": normalize_options(first_field(data, "options", "choices", "answers")),
        })
    return result


def normalize_meal_output(value, *, answered=False):
    if not isinstance(value, dict):
        return value
    data = fields(value)
    range_mapping = first_field(data, "ranges", "range", "nutritionRanges", "nutrientRanges", "nutrition", "macros")
    if range_mapping is None:
        range_mapping = value

    if isinstance(range_mapping, dict):
        original_ranges = fields(range_mapping)
        ranges = {}
        for nutrient, aliases in NUTRIENT_FIELDS.items():
            interval = first_field(original_ranges, nutrient, *aliases)
            if interval is not None:
                ranges[nutrient] = normalize_interval(interval, nutrient)
    else:
        ranges = range_mapping

    assumptions = first_field(data, "assumptions", "assumption", "estimationBasis", "notes")
    if isinstance(assumptions, str):
        assumptions = [assumptions] if assumptions.strip() else []
    questions = [] if answered else normalize_questions(first_field(data, "questions", "clarifications", "clarifyingQuestions"))
    return {"ranges": ranges, "questions": questions, "assumptions": [] if assumptions is None else assumptions}
