package app.fitnesscoach.mobile.trainingoverlay;

import android.app.KeyguardManager;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;
import app.fitnesscoach.mobile.MainActivity;

final class WorkoutOverlayController {
    private static final String OPEN_ACTION = "app.fitnesscoach.mobile.OPEN_OVERLAY_WORKOUT";
    private static final String OPEN_SCHEME = "fitness-workout-overlay";
    private static final String TAG = "WorkoutOverlay";
    private static WorkoutOverlayController instance;

    private final Context context;
    private final KeyguardManager keyguard;
    private final PowerManager power;
    private final WorkoutOverlayState state = new WorkoutOverlayState();
    private Object activityOwner;
    private boolean visible;
    private boolean resumed;
    private boolean requestingPermission;
    private boolean startPending;
    private WorkoutOverlayService service;

    // Created and used on the main thread, except for consumption of the synchronized route.
    static WorkoutOverlayController get(Context context) {
        if (instance == null) instance = new WorkoutOverlayController(context.getApplicationContext());
        return instance;
    }

    private WorkoutOverlayController(Context context) {
        this.context = context;
        keyguard = context.getSystemService(KeyguardManager.class);
        power = context.getSystemService(PowerManager.class);
    }

    void activityCreated(Object owner) {
        activityOwner = owner;
        resumed = false;
        activityStarted(owner);
    }

    void activityStarted(Object owner) {
        if (activityOwner != owner) return;
        visible = true;
        refresh(false);
    }

    void activityResumed(Object owner) {
        if (activityOwner != owner) return;
        resumed = true;
        requestingPermission = false;
        refresh(true);
    }

    void activityPaused(Object owner) {
        if (activityOwner == owner) resumed = false;
    }

    void activityStopped(Object owner) {
        if (activityOwner != owner) return;
        visible = false;
        resumed = false;
        refresh(false);
    }

    void activityDestroyed(Object owner, boolean changingConfigurations) {
        if (activityOwner != owner) return;
        activityOwner = null;
        visible = false;
        resumed = false;
        if (!changingConfigurations) requestingPermission = false;
        refresh(false);
    }

    boolean permissionRequested(Object owner) {
        if (activityOwner != owner || !resumed) return false;
        requestingPermission = true;
        return true;
    }

    void permissionReturned(Object owner) {
        if (activityOwner != owner) return;
        requestingPermission = false;
        refresh(true);
    }

    boolean hasPermission() {
        return Settings.canDrawOverlays(context);
    }

    void permissionChanged() {
        refresh(false);
    }

    void userEnabled(Object owner) {
        if (activityOwner != owner || !resumed) return;
        state.clearDismissal();
        refresh(true);
    }

    void sync(Object owner, WorkoutOverlayState.Session next) {
        if (activityOwner != owner) return;
        state.sync(next, System.currentTimeMillis(), SystemClock.elapsedRealtime());
        refresh(true);
    }

    void serviceStarted(WorkoutOverlayService source) {
        startPending = false;
        service = source;
        refresh(false);
    }

    void serviceStartFailed() {
        startPending = false;
    }

    void serviceDestroyed(WorkoutOverlayService source) {
        if (service != source) return;
        service = null;
        state.sync(null, System.currentTimeMillis(), SystemClock.elapsedRealtime());
    }

    void serviceRefresh(WorkoutOverlayService source) {
        if (service == source) refresh(false);
    }

    void dismiss(WorkoutOverlayService source) {
        if (service != source) return;
        state.dismiss();
        stopService();
    }

    void openFromWindow(WorkoutOverlayService source) {
        if (service != source || visible || requestingPermission || !screenAllowsOverlay() || !hasPermission()) return;
        String token = state.issueOpen(SystemClock.elapsedRealtime());
        if (token == null) return;
        Intent intent = new Intent(context, MainActivity.class)
            .setAction(OPEN_ACTION)
            .setData(Uri.fromParts(OPEN_SCHEME, token, null))
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        try {
            context.startActivity(intent);
        } catch (ActivityNotFoundException | SecurityException | IllegalStateException unavailable) {
            state.clearOpen();
            Log.w(TAG, "Unable to open the workout from the overlay", unavailable);
        }
    }

    boolean acceptOpen(Intent intent) {
        if (!OPEN_ACTION.equals(intent.getAction()) || !hasPermission()) return false;
        Uri data = intent.getData();
        return data != null && OPEN_SCHEME.equals(data.getScheme())
            && state.acceptOpen(data.getSchemeSpecificPart(), SystemClock.elapsedRealtime());
    }

    WorkoutOverlayState.Workout takePendingOpen() {
        return state.takePendingOpen(SystemClock.elapsedRealtime());
    }

    private void refresh(boolean allowStart) {
        long now = SystemClock.elapsedRealtime();
        WorkoutOverlayState.Presentation presentation = state.presentationAt(now);
        if (presentation == null || !hasPermission()) {
            state.clearOpen();
            stopService();
        } else if (service != null) {
            boolean show = !visible && !requestingPermission && screenAllowsOverlay();
            if (!service.present(presentation, show, state.millisUntilExpiry(now))) stopService();
        } else if (allowStart && visible && !requestingPermission && !startPending) {
            startService();
        }
    }

    private boolean screenAllowsOverlay() {
        return power.isInteractive() && !keyguard.isKeyguardLocked();
    }

    private void startService() {
        Intent intent = new Intent(context, WorkoutOverlayService.class);
        try {
            startPending = (Build.VERSION.SDK_INT >= 26 ? context.startForegroundService(intent) : context.startService(intent)) != null;
        } catch (IllegalStateException | SecurityException unavailable) {
            Log.w(TAG, "Unable to start the workout overlay service", unavailable);
        }
    }

    private void stopService() {
        if (service == null) return;
        WorkoutOverlayService stopping = service;
        service = null;
        stopping.stop();
        // A queued start still needs to enter the foreground before it can stop itself safely.
    }
}
