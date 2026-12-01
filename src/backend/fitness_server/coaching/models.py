from typing import Annotated, Literal

from pydantic import Field, StringConstraints, model_validator

from ..api.models import Identifier, LongText, RequestModel, ShortText
from ..records.plans import PlanTemplate

AiKind = Literal["plan", "review", "nutrition", "meal"]
Tier = Literal["basic", "premium"]
OptionalNote = Annotated[str, StringConstraints(max_length=3000)]


class AiTask(RequestModel):
    task_id: Identifier
    kind: AiKind
    tier: Tier
    input: dict


class MealRow(RequestModel):
    food: ShortText
    amount: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)]
    note: OptionalNote = ""


class MealInput(RequestModel):
    meal_id: Identifier
    revision: Annotated[int, Field(ge=1)]
    meal_type: ShortText
    rows: Annotated[list[MealRow], Field(min_length=1, max_length=30)]
    answers: Annotated[dict[ShortText, ShortText], Field(max_length=20)] | None = None


class CoachInput(RequestModel):
    goal: OptionalNote | None = None
    equipment: OptionalNote | None = None
    strength: OptionalNote | None = None
    recovery: OptionalNote | None = None
    availability: OptionalNote | None = None
    notes: OptionalNote | None = None
    meal_habits: OptionalNote | None = None
    workout_id: Identifier | None = None


Amount = Annotated[float, Field(ge=0, le=100_000, allow_inf_nan=False)]
Interval = Annotated[list[Amount], Field(min_length=2, max_length=2)]


class Ranges(RequestModel):
    kcal: Interval
    protein: Interval
    carbs: Interval
    fat: Interval

    @model_validator(mode="after")
    def check_ranges(self):
        if any(lower > upper for lower, upper in (self.kcal, self.protein, self.carbs, self.fat)):
            raise ValueError("营养区间下限大于上限")
        return self


class MealQuestion(RequestModel):
    id: Identifier
    prompt: ShortText
    options: Annotated[list[ShortText], Field(min_length=2, max_length=8)]

    @model_validator(mode="after")
    def check_options(self):
        if "不清楚" not in self.options or len(set(self.options)) != len(self.options):
            raise ValueError("候选选项须唯一且包含不清楚")
        return self


class MealOutput(RequestModel):
    ranges: Ranges
    questions: Annotated[list[MealQuestion], Field(max_length=8)]
    assumptions: Annotated[list[ShortText], Field(max_length=20)]

    @model_validator(mode="after")
    def check_questions(self):
        if len({question.id for question in self.questions}) != len(self.questions):
            raise ValueError("问题标识须唯一")
        return self


class NutritionOutput(RequestModel):
    ranges: Ranges
    explanation: LongText


class CoachOutput(RequestModel):
    plan: PlanTemplate
    rationale: LongText
    evidence: Annotated[list[LongText], Field(min_length=1, max_length=20)]
    nutrition: NutritionOutput | None = None

    @model_validator(mode="after")
    def check_actionable_plan(self):
        days = self.plan.days
        if len(days) > 28 or not any(day.type == "train" for day in days):
            raise ValueError("教练草案须含训练日且最多 28 天")
        for day in days:
            for exercise in day.exercises:
                if len(exercise.name) > 40 or len(exercise.name.splitlines()) != 1:
                    raise ValueError("草案的动作名称须简短，训练提示填入进阶条件或说明")
                if not exercise.progression.strip() or exercise.sets > 12 or exercise.reps_max > 50 or exercise.rest_seconds > 900:
                    raise ValueError("训练草案须含进阶条件和可执行的组次、间歇")
        return self


OUTPUT_MODELS = {"plan": CoachOutput, "review": CoachOutput, "nutrition": NutritionOutput, "meal": MealOutput}
