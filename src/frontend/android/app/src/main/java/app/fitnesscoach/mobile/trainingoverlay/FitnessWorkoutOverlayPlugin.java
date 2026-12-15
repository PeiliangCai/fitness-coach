package app.fitnesscoach.mobile.trainingoverlay;

import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONObject;

@CapacitorPlugin(name = "FitnessWorkoutOverlay")
public final class FitnessWorkoutOverlayPlugin extends Plugin {
    private static final String OPEN_WORKOUT = "openWorkout";
    private static final long MAX_SAFE_INTEGER = 9_007_199_254_740_991L;
    private static final long MAX_EPOCH_MILLIS = 8_640_000_000_000_000L;
    private final Object activityOwner = new Object();
    private WorkoutOverlayController controller;
    private ActivityResultLauncher<Intent> permissionLauncher;
    private PluginCall permissionCall;
    private boolean settingsAvailable = true;

    @Override
    public void load() {
        controller = WorkoutOverlayController.get(getContext());
        controller.activityCreated(activityOwner);
        permissionLauncher = getActivity().getActivityResultRegistry().register("fitness-workout-overlay", getActivity(),
            new ActivityResultContracts.StartActivityForResult(), result -> permissionReturned());
    }

    @PluginMethod
    public void getStatus(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            controller.permissionChanged();
            call.resolve(status());
        });
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            controller.userEnabled(activityOwner);
            if (!settingsAvailable || controller.hasPermission() || permissionCall != null
                || !controller.permissionRequested(activityOwner)) {
                call.resolve(status());
                return;
            }
            permissionCall = call;
            try {
                permissionLauncher.launch(permissionIntent(getContext()));
            } catch (ActivityNotFoundException | SecurityException unavailable) {
                settingsAvailable = false;
                permissionReturned();
            } catch (IllegalStateException finishing) {
                permissionReturned();
            }
        });
    }

    @PluginMethod
    public void sync(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            WorkoutOverlayState.Session session;
            try {
                session = readSession(call.getData().opt("session"));
            } catch (IllegalArgumentException invalid) {
                controller.sync(activityOwner, null);
                call.reject("无效的训练小窗状态。", "INVALID_OVERLAY_SESSION");
                return;
            }
            controller.sync(activityOwner, session);
            call.resolve();
        });
    }

    @PluginMethod
    public void getPendingOpen(PluginCall call) {
        call.resolve(openPayload(controller.takePendingOpen()));
    }

    @Override
    protected void handleOnStart() {
        controller.activityStarted(activityOwner);
    }

    @Override
    protected void handleOnResume() {
        controller.activityResumed(activityOwner);
    }

    @Override
    protected void handleOnPause() {
        controller.activityPaused(activityOwner);
    }

    @Override
    protected void handleOnStop() {
        controller.activityStopped(activityOwner);
    }

    @Override
    protected void handleOnDestroy() {
        controller.activityDestroyed(activityOwner, getActivity().isChangingConfigurations());
        permissionCall = null;
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        if (!controller.acceptOpen(intent)) return;
        getBridge().execute(() -> {
            if (!hasListeners(OPEN_WORKOUT)) return;
            WorkoutOverlayState.Workout workout = controller.takePendingOpen();
            if (workout != null) notifyListeners(OPEN_WORKOUT, openPayload(workout));
        });
    }

    private void permissionReturned() {
        controller.permissionReturned(activityOwner);
        PluginCall call = permissionCall;
        permissionCall = null;
        if (call != null) call.resolve(status());
    }

    private JSObject status() {
        boolean granted = controller.hasPermission();
        return new JSObject().put("supported", settingsAvailable || granted).put("granted", granted);
    }

    static Intent permissionIntent(Context context) {
        Intent intent = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION);
        if (Build.VERSION.SDK_INT < 30) intent.setData(Uri.fromParts("package", context.getPackageName(), null));
        return intent;
    }

    private static JSObject openPayload(WorkoutOverlayState.Workout workout) {
        if (workout == null) return new JSObject();
        return new JSObject().put("workoutId", workout.workoutId()).put("ownerScope", workout.ownerScope());
    }

    static WorkoutOverlayState.Session readSession(Object data) {
        if (data == JSONObject.NULL) return null;
        if (!(data instanceof JSONObject value)) throw new IllegalArgumentException();
        var workout = new WorkoutOverlayState.Workout(text(value, "workoutId"), text(value, "ownerScope"));
        var phase = switch (text(value, "phase")) {
            case "set" -> WorkoutOverlayState.Phase.SET;
            case "rest" -> WorkoutOverlayState.Phase.REST;
            default -> throw new IllegalArgumentException();
        };
        long startedAt = integer(value, "startedAt", 1, MAX_EPOCH_MILLIS);
        Long dueAt = phase == WorkoutOverlayState.Phase.REST
            ? integer(value, "dueAt", startedAt, MAX_EPOCH_MILLIS) : null;
        Double weight = number(value, "weightKg");
        return new WorkoutOverlayState.Session(workout, phase, text(value, "exerciseName").trim(),
            integer(value, "setNumber", 1, MAX_SAFE_INTEGER), weight, optionalInteger(value, "reps", 0),
            optionalInteger(value, "repsMin", 0), optionalInteger(value, "repsMax", 0),
            optionalInteger(value, "targetSets", 1), startedAt, dueAt);
    }

    private static String text(JSONObject value, String key) {
        if (value.opt(key) instanceof String text && !text.trim().isEmpty()) return text;
        throw new IllegalArgumentException();
    }

    private static Double number(JSONObject value, String key) {
        Object item = value.opt(key);
        if (item == null || item == JSONObject.NULL) return null;
        if (item instanceof Number number && Double.isFinite(number.doubleValue()) && number.doubleValue() >= 0) {
            return number.doubleValue();
        }
        throw new IllegalArgumentException();
    }

    private static long integer(JSONObject value, String key, long minimum, long maximum) {
        Double number = number(value, key);
        if (number == null || number < minimum || number > maximum || number != Math.rint(number)) {
            throw new IllegalArgumentException();
        }
        return number.longValue();
    }

    private static Long optionalInteger(JSONObject value, String key, long minimum) {
        return value.isNull(key) ? null : integer(value, key, minimum, MAX_SAFE_INTEGER);
    }
}
