import json
import secrets
from typing import Annotated, Literal

from fastapi import APIRouter
from pydantic import Field, ValidationError, model_validator

from ..accounts.routes import Account
from ..api.dependencies import Db
from ..api.errors import ApiError
from ..api.models import Identifier, RequestModel, Version
from ..storage.database import json_text
from .plans import PlanTemplate

router = APIRouter()
RecordKind = Literal["profile", "measurement", "plan", "workout", "meal"]


class Mutation(RequestModel):
    operation_id: Identifier
    kind: RecordKind
    id: Identifier
    base_version: Version
    data: dict | None
    deleted: bool


class SyncRequest(RequestModel):
    mutations: Annotated[list[Mutation], Field(max_length=100)]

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
def list_records(db: Db, user_id: Account):
    with db.connect() as connection:
        rows = connection.execute("SELECT * FROM records WHERE user_id = ? ORDER BY kind, id", (user_id,))
        return {"records": [record_value(row) for row in rows]}


def apply_change(connection, user_id, item):
    identity = (user_id, item.kind, item.id)
    row = connection.execute("SELECT * FROM records WHERE user_id = ? AND kind = ? AND id = ?", identity).fetchone()
    current = record_value(row) if row else {"kind": item.kind, "id": item.id, "data": None, "version": 0, "deleted": True}
    if current["version"] != item.base_version:
        return {"operationId": item.operation_id, "status": "conflict", "record": current}

    data = None if item.deleted else item.data
    version = current["version"] + 1
    connection.execute(
        "INSERT INTO records(user_id, kind, id, data, version, deleted) VALUES (?, ?, ?, ?, ?, ?) "
        "ON CONFLICT(user_id, kind, id) DO UPDATE SET data=excluded.data, version=excluded.version, deleted=excluded.deleted",
        (*identity, json_text(data) if data is not None else None, version, int(item.deleted)),
    )
    record = {"kind": item.kind, "id": item.id, "data": data, "version": version, "deleted": item.deleted}
    return {"operationId": item.operation_id, "status": "applied", "record": record}


@router.post("/sync")
def sync(data: SyncRequest, db: Db, user_id: Account):
    results = []
    with db.write() as connection:
        for item in data.mutations:
            row = connection.execute(
                "SELECT result FROM sync_operations WHERE user_id = ? AND operation_id = ?",
                (user_id, item.operation_id),
            ).fetchone()
            if row:
                results.append(json.loads(row["result"]))
                continue
            result = apply_change(connection, user_id, item)
            connection.execute("INSERT INTO sync_operations VALUES (?, ?, ?)", (user_id, item.operation_id, json_text(result)))
            results.append(result)
    return {"results": results}


@router.post("/shares")
def create_share(data: ShareRequest, db: Db, user_id: Account):
    with db.write() as connection:
        record = saved_record(connection, user_id, "plan", data.plan_id)
        if record is None:
            raise ApiError(404, "PLAN_NOT_FOUND", "找不到该训练计划。")
        try:
            template = PlanTemplate.model_validate(record).model_dump(by_alias=True)
        except ValidationError as error:
            raise ApiError(422, "INVALID_PLAN_TEMPLATE", "请先补全可分享的训练安排。") from error
        content = json_text(template)
        while True:
            code = "".join(secrets.choice("23456789ABCDEFGHJKLMNPQRSTUVWXYZ") for _ in range(10))
            cursor = connection.execute("INSERT OR IGNORE INTO shares VALUES (?, ?, ?)", (code, user_id, content))
            if cursor.rowcount:
                return {"code": code}


@router.get("/shares/{code}")
def preview_share(code: Identifier, db: Db, user_id: Account):
    with db.connect() as connection:
        row = connection.execute("SELECT template FROM shares WHERE code = ?", (code.upper(),)).fetchone()
    if row is None:
        raise ApiError(404, "SHARE_NOT_FOUND", "找不到该分享码。")
    return {"template": json.loads(row["template"])}
