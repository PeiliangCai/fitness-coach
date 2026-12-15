import json
from typing import Annotated, Literal

from fastapi import APIRouter, Header, Query, Response
from pydantic import Field, ValidationError, model_validator

from ..accounts.routes import Account
from ..api.dependencies import Db
from ..api.errors import ApiError
from ..api.models import Identifier, RequestModel, Version
from ..storage.database import json_text
from .activity import account_reset, changes_activity, reset_result
from .plans import COURSE_FEATURE, PLAN_FEATURES_HEADER, ShareablePlanTemplate, insert_plan_share
from .running import RunSummary

router = APIRouter()
RecordKind = Literal["profile", "measurement", "plan", "workout", "meal", "coach", "run"]


class Mutation(RequestModel):
    operation_id: Identifier
    kind: RecordKind
    id: Identifier
    base_version: Version
    data: dict | None
    deleted: bool

    @model_validator(mode="after")
    def summary_only(self):
        if self.kind == "run" and self.data is not None:
            RunSummary.model_validate(self.data)
        return self


class SyncRequest(RequestModel):
    mutations: Annotated[list[Mutation], Field(max_length=100)]
    reset_generation: Version | None = None

    @model_validator(mode="after")
    def check_batch(self):
        ids = {item.operation_id for item in self.mutations}
        if len(ids) != len(self.mutations):
            raise ValueError("同一批次的操作标识须唯一")
        if any(item.data is None and not item.deleted for item in self.mutations):
            raise ValueError("保存记录须包含 data")
        if len(json_text([item.data for item in self.mutations]).encode()) > 2_000_000:
            raise ValueError("同步批次超过容量")
        return self


class ShareRequest(RequestModel):
    plan_id: Identifier


def record_value(row):
    return {
        "kind": row["kind"], "id": row["id"], "data": json.loads(row["data"]) if row["data"] else None,
        "version": row["version"], "deleted": bool(row["deleted"]),
    }


def saved_record(connection, user_id, kind, id):
    row = connection.execute(
        "SELECT data FROM records WHERE user_id = ? AND kind = ? AND id = ? AND deleted = 0",
        (user_id, kind, id),
    ).fetchone()
    return json.loads(row["data"]) if row else None


@router.get("/records")
def list_records(
    db: Db, user_id: Account,
    include_coach: Annotated[bool, Query(alias="includeCoach")] = False,
    include_runs: Annotated[bool, Query(alias="includeRuns")] = False,
):
    with db.connect() as connection:
        connection.execute("BEGIN")
        marker = account_reset(connection, user_id)
        rows = connection.execute(
            "SELECT * FROM records WHERE user_id = ? AND (? OR kind <> 'coach') AND (? OR kind <> 'run') ORDER BY kind, id",
            (user_id, include_coach, include_runs),
        )
        capabilities = {"runSync": True} if include_runs else {}
        return {"records": [record_value(row) for row in rows], **marker, **capabilities}


def current_record(connection, user_id, kind, record_id):
    row = connection.execute(
        "SELECT * FROM records WHERE user_id = ? AND kind = ? AND id = ?", (user_id, kind, record_id),
    ).fetchone()
    return record_value(row) if row else {"kind": kind, "id": record_id, "data": None, "version": 0, "deleted": True}


def apply_change(connection, user_id, item, current):
    if current["version"] != item.base_version:
        return {"operationId": item.operation_id, "status": "conflict", "record": current}

    data = None if item.deleted else item.data
    version = current["version"] + 1
    connection.execute(
        "INSERT INTO records(user_id, kind, id, data, version, deleted) VALUES (?, ?, ?, ?, ?, ?) "
        "ON CONFLICT(user_id, kind, id) DO UPDATE SET data=excluded.data, version=excluded.version, deleted=excluded.deleted",
        (user_id, item.kind, item.id, json_text(data) if data is not None else None, version, int(item.deleted)),
    )
    record = {"kind": item.kind, "id": item.id, "data": data, "version": version, "deleted": item.deleted}
    return {"operationId": item.operation_id, "status": "applied", "record": record}


@router.post("/sync")
def sync(data: SyncRequest, db: Db, user_id: Account):
    results = []
    with db.write() as connection:
        marker = account_reset(connection, user_id)
        stale = (data.reset_generation or 0) != marker["resetGeneration"]
        for item in data.mutations:
            current = current_record(connection, user_id, item.kind, item.id)
            row = connection.execute(
                "SELECT result FROM sync_operations WHERE user_id = ? AND operation_id = ?",
                (user_id, item.operation_id),
            ).fetchone()
            if stale and changes_activity(item, current):
                result = reset_result(item.operation_id, item.kind, item.id)
            elif row:
                result = json.loads(row["result"])
            else:
                result = apply_change(connection, user_id, item, current)
            if row is None:
                connection.execute("INSERT INTO sync_operations VALUES (?, ?, ?)", (user_id, item.operation_id, json_text(result)))
            if result["status"] == "reset":
                identity = (result["record"]["kind"], result["record"]["id"])
                result = {
                    **result,
                    "status": "conflict" if data.reset_generation is None else "reset",
                    "record": current if identity == (item.kind, item.id) else current_record(connection, user_id, *identity),
                }
            results.append(result)
    return {"results": results, **marker}


@router.post("/shares")
def create_share(data: ShareRequest, db: Db, user_id: Account):
    with db.write() as connection:
        record = saved_record(connection, user_id, "plan", data.plan_id)
        if record is None:
            raise ApiError(404, "PLAN_NOT_FOUND", "找不到该训练计划。")
        try:
            template = ShareablePlanTemplate.model_validate(record)
        except ValidationError as error:
            raise ApiError(422, "INVALID_PLAN_TEMPLATE", "请先补全可分享的训练安排。") from error
        return {"code": insert_plan_share(connection, user_id, template)}


@router.get("/shares/{code}")
def preview_share(
    code: Identifier, db: Db, user_id: Account, response: Response,
    features: Annotated[str, Header(alias=PLAN_FEATURES_HEADER)] = "",
):
    with db.connect() as connection:
        row = connection.execute("SELECT template FROM shares WHERE code = ?", (code.upper(),)).fetchone()
    if row is None:
        raise ApiError(404, "SHARE_NOT_FOUND", "找不到该分享码。")
    template = json.loads(row["template"])
    if any("course" in day for day in template["days"]):
        if COURSE_FEATURE not in {feature.strip() for feature in features.split(",")}:
            raise ApiError(409, "COURSE_CLIENT_REQUIRED", "这个计划包含跟练课程，请更新应用后再导入。")
        response.headers["Cache-Control"] = "no-store"
    return {"template": template}
