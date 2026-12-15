"""Only non-geographic summaries are part of account sync."""
from datetime import date
from typing import Annotated

from pydantic import Field, field_validator, model_validator

from ..api.models import RequestModel


class RunSplit(RequestModel):
    meters: float = Field(gt=0, le=1000.01, allow_inf_nan=False)
    duration_ms: int = Field(ge=0)


class RunSummary(RequestModel):
    date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    started_at: int = Field(gt=0)
    ended_at: int = Field(gt=0)
    duration_ms: int = Field(gt=0)
    distance_m: float = Field(gt=0, allow_inf_nan=False)
    gaps: int = Field(ge=0)
    splits: Annotated[list[RunSplit], Field(min_length=1, max_length=1000)]

    @field_validator("date")
    @classmethod
    def check_day(cls, value):
        date.fromisoformat(value)
        return value

    @model_validator(mode="after")
    def check_totals(self):
        if abs(sum(item.meters for item in self.splits) - self.distance_m) > 0.1:
            raise ValueError("分段距离与总里程不一致")
        if sum(item.duration_ms for item in self.splits) != self.duration_ms:
            raise ValueError("分段时间与跑步用时不一致")
        return self
