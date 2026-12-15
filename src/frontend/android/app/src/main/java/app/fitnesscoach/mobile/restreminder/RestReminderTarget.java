package app.fitnesscoach.mobile.restreminder;

import org.json.JSONException;
import org.json.JSONObject;

record RestReminderTarget(String owner, String workoutId, String stamp, long dueAt, boolean exact, String action, long voiceStartsAt) {
    static final long FOREGROUND_GRACE_MS = 2_000;
    static final long BACKGROUND_GRACE_MS = 10_000;

    RestReminderTarget(String owner, String workoutId, String stamp, long dueAt, boolean exact) {
        this(owner, workoutId, stamp, dueAt, exact, null, 0);
    }

    RestReminderTarget(String owner, String workoutId, String stamp, long dueAt, boolean exact, String action) {
        this(owner, workoutId, stamp, dueAt, exact, action, 0);
    }

    static RestReminderTarget read(JSONObject data) throws JSONException {
        return new RestReminderTarget(data.getString("owner"), data.getString("workoutId"),
            data.getString("stamp"), data.getLong("dueAt"), data.getBoolean("exact"), data.optString("action", null),
            data.optLong("voiceStartsAt", 0));
    }

    JSONObject toJson() throws JSONException {
        return new JSONObject().put("owner", owner).put("workoutId", workoutId).put("stamp", stamp)
            .put("dueAt", dueAt).put("exact", exact).put("action", action).put("voiceStartsAt", voiceStartsAt);
    }

    boolean sameRest(RestReminderTarget other) {
        return owner.equals(other.owner) && workoutId.equals(other.workoutId) && stamp.equals(other.stamp)
            && dueAt == other.dueAt && voiceStartsAt == other.voiceStartsAt && java.util.Objects.equals(action, other.action);
    }

    boolean canStart(long now, boolean fresh, boolean foreground) {
        return dueAt > now || fresh && foreground && canAlert(now, true);
    }

    boolean canAlert(long now, boolean foreground) {
        return now >= dueAt && now - dueAt <= (foreground ? FOREGROUND_GRACE_MS : BACKGROUND_GRACE_MS);
    }
}
