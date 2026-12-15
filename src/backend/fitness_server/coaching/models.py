from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Literal

from pydantic import Field, StringConstraints, field_validator, model_validator

from ..api.models import Identifier, LongText, RequestModel, ShortText, Version
from ..records.plans import PlanTemplate, ShareablePlanTemplate
from .plan_import import PlanImportOutput

AiKind = Literal["plan", "review", "nutrition", "meal", "chat", "plan_import"]
Tier = Literal["basic", "premium"]
OptionalNote = Annotated[str, StringConstraints(max_length=3000)]
DialogueText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1200)]
PerformanceText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=1200)]


class AiTask(RequestModel):
    task_id: Identifier
    kind: AiKind
    tier: Tier
    input: dict
    lookup_only: bool = False
    reset_generation: Version | None = None


class MealRow(RequestModel):
    food: ShortText
    amount: Annotated[str, StringConstraints(strip_whitespace=True, max_length=300)]
    note: OptionalNote = ""


class MealDetailAnswer(RequestModel):
    row_index: Annotated[int, Field(ge=0, lt=30)]
    kind: Literal["portion", "ingredients", "preparation"]
    answer: ShortText


class MealConfirmation(RequestModel):
    details: Annotated[list[MealDetailAnswer], Field(max_length=90)]


class MealInput(RequestModel):
    meal_id: Identifier
    revision: Annotated[int, Field(ge=1)]
    meal_type: ShortText
    rows: Annotated[list[MealRow], Field(min_length=1, max_length=30)]
    answers: Annotated[dict[ShortText, ShortText], Field(max_length=20)] | None = None
    confirmation: MealConfirmation | None = None

    @model_validator(mode="after")
    def check_confirmation(self):
        if self.confirmation is not None:
            details = self.confirmation.details
            if self.answers is not None or any(item.row_index >= len(self.rows) for item in details):
                raise ValueError("确认答案须关联本餐的一行食物")
            if len({(item.row_index, item.kind) for item in details}) != len(details):
                raise ValueError("每行食物的同类细节只能确认一次")
        return self


class CoachPreferences(RequestModel):
    goal: OptionalNote | None = None
    equipment: OptionalNote | None = None
    strength: OptionalNote | None = None
    recovery: OptionalNote | None = None
    availability: OptionalNote | None = None
    notes: OptionalNote | None = None
    meal_habits: OptionalNote | None = None


class ChatTurn(RequestModel):
    role: Literal["user", "assistant"]
    content: DialogueText


ChatHistory = Annotated[list[ChatTurn], Field(max_length=12)]


class TrainingAbility(RequestModel):
    level: Literal["beginner", "regular", "returning"]
    recent_performance: PerformanceText | None = None
    needs_reassessment: Literal[True] | None = None

    @model_validator(mode="after")
    def check_reassessment(self):
        if self.needs_reassessment and (self.level != "returning" or self.recent_performance):
            raise ValueError("只有恢复训练且没有可参考的近期表现时可重新评估")
        return self


class ChatInput(RequestModel):
    message: DialogueText
    history: ChatHistory = Field(default_factory=list)
    preferences: CoachPreferences | None = None
    training_ability: TrainingAbility | None = None


class CoachInput(CoachPreferences):
    workout_id: Identifier | None = None
    history: ChatHistory = Field(default_factory=list)
    preferences: CoachPreferences | None = None
    draft: dict | None = None
    feedback: DialogueText | None = None

    @model_validator(mode="after")
    def check_revision(self):
        if (self.draft is None) != (self.feedback is None):
            raise ValueError("修订草案时须同时提供草案及调整要求")
        return self


class PlanPreferences(CoachPreferences):
    experience: OptionalNote | None = None


class PlanInput(CoachInput):
    preferences: PlanPreferences | None = None
    experience: OptionalNote | None = None
    training_ability: TrainingAbility | None = None
    plan_request: DialogueText | None = None


class PlanRevisionInput(CoachPreferences):
    source_template: ShareablePlanTemplate
    feedback: DialogueText
    history: ChatHistory = Field(default_factory=list)
    preferences: PlanPreferences | None = None

    @model_validator(mode="after")
    def check_training_day(self):
        if not any(day.type == "train" for day in self.source_template.days):
            raise ValueError("用于调整的计划需要包含训练")
        return self


HeightCm = Annotated[float, Field(ge=80, le=260, allow_inf_nan=False)]
WeightKg = Annotated[float, Field(ge=25, le=500, allow_inf_nan=False)]
MeasurementDate = Annotated[str, StringConstraints(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")]


class NutritionProfile(RequestModel):
    height_cm: HeightCm | None = None
    weight_kg: WeightKg | None = None
    weight_date: MeasurementDate | None = None
    weight_source: Literal["recorded", "reported"] | None = None
    age_years: Annotated[int, Field(ge=18, le=120)] | None = None
    activity: Literal["inactive", "lowActive", "active", "veryActive"] | None = None
    equation_sex: Literal["female", "male"] | None = None

    @model_validator(mode="after")
    def check_measurement(self):
        if (self.weight_kg is None) != (self.weight_date is None):
            raise ValueError("体重需要对应测量日期")
        if self.weight_date is not None:
            # The submitted date belongs to the user's local calendar.
            if date.fromisoformat(self.weight_date) > datetime.now(timezone(timedelta(hours=14))).date():
                raise ValueError("体重测量日期应为今天或更早")
        elif self.weight_source is not None:
            raise ValueError("体重来源需要对应体重记录")
        return self


class NutritionInput(CoachInput):
    nutrition_profile: NutritionProfile | None = None
    nutrition_request: DialogueText | None = None


Amount = Annotated[float, Field(ge=0, le=100_000, allow_inf_nan=False)]
Interval = Annotated[list[Amount], Field(min_length=2, max_length=2)]


class Ranges(RequestModel):
    kcal: Interval
    protein: Interval
    carbs: Interval
    fat: Interval

    @field_validator("kcal", "protein", "carbs", "fat")
    @classmethod
    def check_interval(cls, interval):
        if interval[0] > interval[1]:
            raise ValueError("营养区间下限大于上限")
        return interval


class MealQuestion(RequestModel):
    id: Identifier
    prompt: ShortText
    options: Annotated[list[ShortText], Field(min_length=2, max_length=4)]

    @field_validator("options")
    @classmethod
    def check_options(cls, options):
        if "不清楚" not in options or len(set(options)) != len(options):
            raise ValueError("候选选项须唯一且包含不清楚")
        return options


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
    summary: ShortText | None = None
    basis: Annotated[list[ShortText], Field(max_length=5)] | None = None
    adjustment: ShortText | None = None
    energy_estimate: Literal["reference", "personal"] | None = None


class ChatOutput(RequestModel):
    reply: DialogueText
    options: Annotated[list[ShortText], Field(max_length=4)]


class ChatModelOutput(ChatOutput):
    topic: Literal["training", "nutrition", "recovery", "review", "clarify", "plan_request", "nutrition_request", "off_topic", "unsafe"]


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


OUTPUT_MODELS = {
    "plan": CoachOutput, "review": CoachOutput, "nutrition": NutritionOutput, "meal": MealOutput, "chat": ChatModelOutput,
    "plan_import": PlanImportOutput,
}
