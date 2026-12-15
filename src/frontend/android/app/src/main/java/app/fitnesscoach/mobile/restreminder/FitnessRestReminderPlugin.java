package app.fitnesscoach.mobile.restreminder;

import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONException;
import org.json.JSONObject;

@CapacitorPlugin(name = "FitnessRestReminder")
public final class FitnessRestReminderPlugin extends Plugin {
    private RestReminderScheduler scheduler;

    @Override
    public void load() {
        scheduler = RestReminderScheduler.get(getContext());
        scheduler.observe(this);
        handleOnNewIntent(getActivity().getIntent());
    }

    @Override
    protected void handleOnResume() {
        scheduler.activityResumed(this);
    }

    @Override
    protected void handleOnPause() {
        scheduler.activityPaused(this);
    }

    @Override
    protected void handleOnDestroy() {
        scheduler.activityPaused(this);
        scheduler.removeObserver(this);
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (intent == null) return;
        String token = intent.getStringExtra(RestReminderFeedback.ALERT_TOKEN);
        if (token != null) scheduler.stopAlert(token);
    }

    void alertChanged(JSObject state) {
        notifyListeners("alertChanged", state);
    }

    @PluginMethod
    public void sync(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            try {
                Object raw = call.getData().get("target");
                RestReminderTarget next = raw == JSONObject.NULL ? null : RestReminderTarget.read((JSONObject) raw);
                scheduler.sync(next, call.getBoolean("fresh", false), call.getBoolean("settleElapsed", false));
                if (call.getBoolean("clearAlert", false)) scheduler.clearAlerts();
                call.resolve();
            } catch (JSONException | ClassCastException invalid) {
                call.reject("训练计时信息无效。", "INVALID_REST_TARGET");
            }
        });
    }

    @PluginMethod
    public void completeSet(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            String owner = call.getString("owner");
            String workoutId = call.getString("workoutId");
            String stamp = call.getString("stamp");
            String name = call.getString("name");
            if (owner == null || workoutId == null || stamp == null || name == null) {
                call.reject("本组完成信息无效。", "INVALID_SET_COMPLETION");
                return;
            }
            scheduler.completeSet(new RestReminderTarget(owner, workoutId, stamp, System.currentTimeMillis(), false, name));
            call.resolve();
        });
    }

    @PluginMethod
    public void syncPreparationVoice(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            scheduler.syncPreparationVoice(call.getLong("deadline"));
            call.resolve();
        });
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        getBridge().executeOnMainThread(() -> call.resolve(scheduler.feedback.status()));
    }

    @PluginMethod
    public void getAlert(PluginCall call) {
        getBridge().executeOnMainThread(() -> call.resolve(scheduler.alertState()));
    }

    @PluginMethod
    public void stopAlert(PluginCall call) {
        getBridge().executeOnMainThread(() -> call.resolve(new JSObject().put("stopped", scheduler.stopAlert(call.getString("id")))));
    }

    @PluginMethod
    public void acknowledgeWorkout(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            scheduler.acknowledgeWorkout(call.getString("owner"), call.getString("workoutId"));
            call.resolve();
        });
    }

    @PluginMethod
    public void preview(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            RestReminderFeedback.Playback feedback = scheduler.previewInApp();
            call.resolve(new JSObject().put("sound", feedback.sound()).put("vibration", feedback.vibration())
                .put("status", scheduler.feedback.status(feedback.device())).put("alert", scheduler.alertState().opt("alert")));
        });
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            String packageName = getContext().getPackageName();
            if (Build.VERSION.SDK_INT >= 26) {
                boolean channel = call.getBoolean("channel", false);
                Intent intent = new Intent(channel ? Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS : Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, packageName);
                if (channel) intent.putExtra(Settings.EXTRA_CHANNEL_ID, RestReminderFeedback.CHANNEL);
                if (tryOpen(intent)) {
                    call.resolve();
                    return;
                }
            }
            if (tryOpen(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", packageName, null)))) {
                call.resolve();
            } else {
                call.reject("无法打开系统设置。请在系统设置中找到修身录的通知。", "REST_SETTINGS_UNAVAILABLE");
            }
        });
    }

    private boolean tryOpen(Intent intent) {
        try {
            getActivity().startActivity(intent);
            return true;
        } catch (ActivityNotFoundException | SecurityException unavailable) {
            return false;
        }
    }
}
