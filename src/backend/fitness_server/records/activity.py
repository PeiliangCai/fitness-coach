ACTIVITY_TASK_KINDS = ("plan", "review", "nutrition", "meal", "plan_import")
ACTIVITY_RECORD_KINDS = {"plan", "workout", "meal", "run"}


def account_reset(connection, user_id):
    marker = connection.execute(
        "SELECT generation, cutoff FROM account_activity_resets WHERE user_id = ?", (user_id,),
    ).fetchone()
    return {
        "resetGeneration": marker["generation"] if marker else 0,
        "resetCutoff": marker["cutoff"] if marker else None,
    }


def activity_removal(kind, record_id, data):
    if kind in ACTIVITY_RECORD_KINDS:
        return kind, None
    if kind == "profile" and data is not None and "nutritionTarget" in data:
        return "profileNutritionTarget", {key: value for key, value in data.items() if key != "nutritionTarget"}
    if kind != "coach":
        return None
    if data is None:
        return ("coachDraft", None) if record_id.startswith("draft-") else None
    if data.get("type") == "draft":
        return "coachDraft", None
    if data.get("type") == "message" and isinstance(data.get("message"), dict):
        message = data["message"]
        request = message.get("request")
        drop_request = False
        if isinstance(request, dict):
            fields = request.get("input")
            contains_activity = isinstance(fields, dict) and (
                bool(fields.get("history")) or "draft" in fields or "workoutId" in fields
            )
            drop_request = (
                request.get("kind") in ACTIVITY_TASK_KINDS
                or bool(request.get("previousDraftId"))
                or contains_activity
            )
        if "draftId" in message or "planIntake" in message or drop_request:
            clean = {**message, "omitFromHistory": True}
            clean.pop("draftId", None)
            clean.pop("planIntake", None)
            if drop_request:
                clean.pop("request")
            return "coachMessage", {**data, "message": clean}
    if data.get("type") == "settings" and isinstance(data.get("settings"), dict):
        settings = data["settings"]
        active_stage = settings.get("stage") not in (None, "welcome", "open")
        if "workout" in settings or active_stage:
            clean = {**settings}
            clean.pop("workout", None)
            if active_stage:
                clean["stage"] = "open"
            return "coachSettings", {**data, "settings": clean}
    return None


def changes_activity(item, current):
    proposed = None if item.deleted else item.data
    if item.kind == "profile":
        original_target = _nutrition_field(current["data"])
        proposed_target = _nutrition_field(proposed)
        return original_target != proposed_target
    return (
        activity_removal(item.kind, item.id, proposed) is not None
        or activity_removal(item.kind, item.id, current["data"]) is not None
    )


def _nutrition_field(data):
    return (data["nutritionTarget"],) if data is not None and "nutritionTarget" in data else ()


def reset_result(operation_id, kind, record_id):
    return {"operationId": operation_id, "status": "reset", "record": {"kind": kind, "id": record_id}}


def retired_activity_task(connection, user_id, task_id):
    return connection.execute(
        "SELECT 1 FROM retired_activity_tasks WHERE user_id = ? AND task_id = ?", (user_id, task_id),
    ).fetchone() is not None
