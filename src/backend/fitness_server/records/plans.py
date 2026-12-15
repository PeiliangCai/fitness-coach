import secrets
from sqlite3 import Connection
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic.alias_generators import to_camel

from ..api.models import ShortText
from ..storage.database import json_text

MAX_PLAN_ROUNDS = 12
PLAN_FEATURES_HEADER = "X-Fitness-Plan-Features"
COURSE_FEATURE = "course-v1"
PositiveCourseTarget = Annotated[int, Field(gt=0, le=2**53 - 1)]


class TemplateModel(BaseModel):
    model_config = ConfigDict(alias_generator=to_camel, extra="ignore", strict=True, allow_inf_nan=False)


class Exercise(TemplateModel):
    id: ShortText
    name: ShortText
    sets: Annotated[int, Field(gt=0)]
    reps_min: Annotated[int, Field(gt=0)]
    reps_max: Annotated[int, Field(gt=0)]
    weight_kg: Annotated[float, Field(ge=0)]
    rest_seconds: Annotated[int, Field(ge=0)]
    progression: Annotated[str, Field(max_length=3000)]

    @model_validator(mode="after")
    def check_reps(self):
        if self.reps_min > self.reps_max:
            raise ValueError("动作次数下限大于上限")
        return self


class Day(TemplateModel):
    title: ShortText
    type: Literal["train", "rest"]
    exercises: Annotated[list[Exercise], Field(max_length=60)]

    @model_validator(mode="after")
    def check_exercises(self):
        if (self.type == "train") != bool(self.exercises):
            raise ValueError("训练日须含动作，休息日动作须为空")
        if len({exercise.id for exercise in self.exercises}) != len(self.exercises):
            raise ValueError("一天内动作标识须唯一")
        return self


class PlanTemplate(TemplateModel):
    name: ShortText
    days: Annotated[list[Day], Field(min_length=1, max_length=366)]


class CourseStepModel(TemplateModel):
    id: ShortText

    @model_validator(mode="before")
    @classmethod
    def check_step_fields(cls, value):
        if isinstance(value, dict):
            step_fields = {"name", "catalogId", "side", "weightKg", "reps", "seconds"}
            allowed = {field.alias for field in cls.model_fields.values()}
            if (step_fields & value.keys()) - allowed:
                raise ValueError("步骤包含与类型不符的字段")
        return value


class CourseAction(CourseStepModel):
    name: ShortText
    catalog_id: ShortText | None = None
    side: Literal["left", "right", "both"] | None = None
    weight_kg: Annotated[float, Field(ge=0)] | None = None

    @model_validator(mode="after")
    def check_optional_fields(self):
        if (("catalog_id" in self.model_fields_set and self.catalog_id is None)
                or ("side" in self.model_fields_set and self.side is None)):
            raise ValueError("未知的动作库条目和单双侧应省略")
        return self


class CourseReps(CourseAction):
    kind: Literal["reps"]
    reps: PositiveCourseTarget


class CourseDuration(CourseAction):
    kind: Literal["duration"]
    seconds: PositiveCourseTarget


class CourseOpen(CourseAction):
    kind: Literal["open"]


class CourseRest(CourseStepModel):
    kind: Literal["rest"]
    seconds: PositiveCourseTarget


CourseStep = Annotated[CourseReps | CourseDuration | CourseOpen | CourseRest, Field(discriminator="kind")]


class CourseSection(TemplateModel):
    id: ShortText
    title: ShortText
    steps: list[CourseStep]


class CoursePlan(TemplateModel):
    sections: list[CourseSection]

    @model_validator(mode="after")
    def check_course(self):
        steps = [step for section in self.sections for step in section.steps]
        if not any(isinstance(step, CourseAction) for step in steps):
            raise ValueError("跟练日须含至少一个动作")
        if (len({section.id for section in self.sections}) != len(self.sections)
                or len({step.id for step in steps}) != len(steps)):
            raise ValueError("跟练日的分段标识和步骤标识须分别唯一")
        return self


class ShareableDay(Day):
    course: CoursePlan | None = None

    @model_validator(mode="after")
    def check_exercises(self):
        if "course" not in self.model_fields_set:
            return super().check_exercises()
        if self.course is None or self.type != "train" or self.exercises:
            raise ValueError("跟练安排只用于训练日，且传统动作列表须为空")
        return self


class ShareablePlanTemplate(PlanTemplate):
    days: Annotated[list[ShareableDay], Field(min_length=1, max_length=366)]
    repeat_count: Annotated[int, Field(ge=1, le=MAX_PLAN_ROUNDS)] | None = None


def insert_plan_share(connection: Connection, user_id: str, template: ShareablePlanTemplate) -> str:
    excluded = {"repeat_count"} if template.repeat_count is None else None
    content = json_text(template.model_dump(by_alias=True, exclude_unset=True, exclude=excluded))
    while True:
        code = "".join(secrets.choice("23456789ABCDEFGHJKLMNPQRSTUVWXYZ") for _ in range(10))
        inserted = connection.execute(
            "INSERT INTO shares (code, user_id, template) VALUES (?, ?, ?) ON CONFLICT(code) DO NOTHING",
            (code, user_id, content),
        )
        if inserted.rowcount:
            return code
