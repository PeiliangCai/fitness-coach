from typing import Annotated, Literal

from pydantic import Field, StringConstraints

from ..api.models import RequestModel, Version

REPORT_ID_PATTERN = r"^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$"
ReportId = Annotated[str, StringConstraints(pattern=REPORT_ID_PATTERN, to_lower=True)]
Description = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=1_000)]
AppVersion = Annotated[str, StringConstraints(pattern=r"^[0-9]{1,6}(?:\.[0-9]{1,6}){0,3}$")]
ErrorReference = Annotated[str, StringConstraints(pattern=r"^[0-9A-F]{12}$")]


class ReportContext(RequestModel):
    page: Literal["login", "training", "running", "plans", "meals", "coach", "account"]
    activity: Literal[
        "idle", "run_recording", "run_history", "training_today", "training_free", "training_session", "training_rest", "plan_edit",
        "exercise_library", "meal_edit", "meal_review", "meal_estimate", "coach_chat", "coach_generating",
        "training_draft", "nutrition_draft", "account_settings", "body_records", "updates", "reminders", "login", "other",
    ]
    app_version: AppVersion | None
    page_version: Version | None
    online: bool
    error_references: Annotated[list[ErrorReference], Field(max_length=5)]


class ReportSubmission(RequestModel):
    report_id: ReportId
    description: Description
    context: ReportContext
