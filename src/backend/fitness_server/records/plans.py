from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator
from pydantic.alias_generators import to_camel

from ..api.models import ShortText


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
