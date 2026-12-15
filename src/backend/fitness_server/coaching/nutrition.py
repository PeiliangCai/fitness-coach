import json
import math
from datetime import datetime
from zoneinfo import ZoneInfo

from pydantic import TypeAdapter, ValidationError

from .models import HeightCm, NutritionProfile

HEIGHT = TypeAdapter(HeightCm)

# NASEM Dietary Reference Intakes for Energy (2023), table 5-16. Each row is
# intercept, age, height in cm and weight in kg for the selected activity category.
# https://www.nationalacademies.org/read/26818/chapter/7
ENERGY_EQUATIONS = {
    "female": {
        "inactive": (584.90, -7.01, 5.72, 11.71),
        "lowActive": (575.77, -7.01, 6.60, 12.14),
        "active": (710.25, -7.01, 6.54, 12.34),
        "veryActive": (511.83, -7.01, 9.07, 12.56),
    },
    "male": {
        "inactive": (753.07, -10.83, 6.50, 14.10),
        "lowActive": (581.47, -10.83, 8.30, 14.94),
        "active": (1004.82, -10.83, 6.52, 15.91),
        "veryActive": (-517.88, -10.83, 15.61, 19.11),
    },
}

ACTIVITY_LABELS = {
    "inactive": "日常活动较少",
    "lowActive": "有部分走动或轻度活动",
    "active": "多数天有较多走动或中等活动",
    "veryActive": "日常体力活动很多",
}

NUTRITION_ADJUSTMENT = "先观察 2–3 周的平均体重、饥饿感和训练表现，再按目标小幅调整，并用同样的方式复核。"


def read_saved_nutrition_profile(connection, user_id, profile):
    try:
        height = HEIGHT.validate_python(profile.get("heightCm"), strict=True)
    except ValidationError:
        height = None
    today = datetime.now(ZoneInfo("Asia/Shanghai")).date().isoformat()
    rows = connection.execute(
        "SELECT data FROM records WHERE user_id = ? AND kind = 'measurement' AND deleted = 0 "
        "AND json_type(data, '$.date') = 'text' AND json_extract(data, '$.date') <= ? "
        "AND json_type(data, '$.weightKg') IN ('real', 'integer') "
        "ORDER BY json_extract(data, '$.date') DESC, version DESC, id DESC",
        (user_id, today),
    )
    for row in rows:
        data = json.loads(row["data"])
        try:
            return NutritionProfile.model_validate({
                "heightCm": height, "weightKg": data["weightKg"], "weightDate": data["date"], "weightSource": "recorded",
            })
        except ValidationError:
            continue
    return NutritionProfile(heightCm=height)


def nutrition_estimate(profile):
    height, weight, age = profile.height_cm, profile.weight_kg, profile.age_years
    activity, equation_sex = profile.activity, profile.equation_sex
    energy_kind = "reference"
    kcal = [1600, 3000]
    facts = ["热量采用健康成人的宽参考区间。结合身高、体重、年龄、日常活动和公式用性别，可进一步估算维持热量。"]
    if height is not None and weight is not None and age is not None and age >= 19 and activity and equation_sex:
        baseline, age_factor, height_factor, weight_factor = ENERGY_EQUATIONS[equation_sex][activity]
        maintenance = baseline + age_factor * age + height_factor * height + weight_factor * weight
        if maintenance >= 1200:
            # Round outward. This working band leaves room for prediction error and
            # for error in self-reported activity. It is an application estimate.
            margin = max(350, maintenance * 0.12)
            kcal = [max(1200, math.floor((maintenance - margin) / 50) * 50), math.ceil((maintenance + margin) / 50) * 50]
            energy_kind = "personal"
            facts = [f"热量按 {height:g} 厘米、{age} 岁、{ACTIVITY_LABELS[activity]}等资料估算，区间以维持热量为起点。"]

    protein = [55, 160]
    if weight is not None:
        measured = "体测记录" if profile.weight_source == "recorded" else "本次填写"
        # ISSN guidance applies to exercising adults. Keep the common reference if a
        # body-weight conversion does not fit the supported energy estimate.
        low, high = math.ceil(1.4 * weight), math.floor(2.0 * weight)
        if high * 4 <= kcal[1] * 0.35:
            protein = [low, high]
            facts.append(f"蛋白质参考健康运动人群每日每公斤 1.4–2.0 克，结合{measured} {weight:g} 公斤（{profile.weight_date}）。")
        else:
            facts.append(f"已参考 {weight:g} 公斤（{profile.weight_date}），蛋白质需结合合适的总热量再估。")
    else:
        facts.append("当前缺少体重，蛋白质先给通用参考。")

    def grams(low_share, high_share, kcal_per_gram):
        return [math.floor(kcal[0] * low_share / kcal_per_gram / 5) * 5,
                math.ceil(kcal[1] * high_share / kcal_per_gram / 5) * 5]

    facts.append("碳水和脂肪随热量搭配，记录时先看总热量，再在区间内选择。")
    return {
        "ranges": {"kcal": kcal, "protein": protein, "carbs": grams(0.45, 0.65, 4), "fat": grams(0.20, 0.35, 9)},
        "energyEstimate": energy_kind, "basis": facts,
    }


def complete_nutrition_output(result, context):
    if estimate := context.get("targetEstimate"):
        result.update(ranges=estimate["ranges"], energyEstimate=estimate["energyEstimate"])
        result["basis"] = list(dict.fromkeys([*estimate["basis"], *result.get("basis", [])]))[:5]
    elif previous := context.get("revisionRequest"):
        energy_estimate = previous["draft"].get("energyEstimate")
        if energy_estimate is None:
            result.pop("energyEstimate", None)
        else:
            result["energyEstimate"] = energy_estimate
    result.setdefault("adjustment", NUTRITION_ADJUSTMENT)
    return result
