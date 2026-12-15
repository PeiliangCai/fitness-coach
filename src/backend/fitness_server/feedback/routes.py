from datetime import datetime, timezone

from fastapi import APIRouter, Request
from pydantic import ValidationError
from starlette.concurrency import run_in_threadpool

from ..accounts.routes import Account
from ..api.dependencies import Db
from ..api.errors import ApiError
from ..storage.database import Database, json_text
from .models import ReportSubmission

router = APIRouter(prefix="/feedback")
REPORT_BODY_LIMIT = 16 * 1024


def store_report(db: Database, user_id: str, data: ReportSubmission):
    context = json_text(data.context.model_dump(by_alias=True))
    with db.write() as connection:
        saved = connection.execute(
            "SELECT description, context, received_at FROM feedback_reports WHERE user_id = ? AND report_id = ?",
            (user_id, data.report_id),
        ).fetchone()
        if saved is None:
            received_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            connection.execute(
                "INSERT INTO feedback_reports (user_id, report_id, description, context, received_at) VALUES (?, ?, ?, ?, ?)",
                (user_id, data.report_id, data.description, context, received_at),
            )
        else:
            if saved["description"] != data.description or saved["context"] != context:
                raise ApiError(409, "FEEDBACK_REPORT_MISMATCH", "此报告编号已用于另一份报告。")
            received_at = saved["received_at"]
    return {"reportId": data.report_id, "receivedAt": received_at}


@router.post("/reports")
async def submit_report(request: Request, db: Db, user_id: Account):
    body = bytearray()
    async for chunk in request.stream():
        if len(body) + len(chunk) > REPORT_BODY_LIMIT:
            raise ApiError(413, "FEEDBACK_TOO_LARGE", "报告超过接收容量。")
        body.extend(chunk)
    try:
        data = ReportSubmission.model_validate_json(body)
    except ValidationError:
        # User-provided validation paths can contain private data as well as values.
        raise ApiError(422, "VALIDATION_ERROR", "报告内容不符合接口约定。") from None
    return await run_in_threadpool(store_report, db, user_id, data)
