package app.fitnesscoach.mobile.restreminder;

import android.app.AlarmManager;
import android.app.KeyguardManager;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import java.util.LinkedHashSet;
import java.util.UUID;
import org.json.JSONException;
import org.json.JSONObject;

final class RestReminderScheduler {
    private static final String TAG = "RestReminder";
    private static final String PENDING = "pending";
    private static final String DEADLINE_SCHEME = "fitness-rest-deadline";
    private enum AlarmMode { NONE, EXACT, INEXACT }
    private record Ticket(String token, RestReminderTarget rest) {}
    private record Alert(String token, RestReminderTarget target, boolean background) {
        Alert inBackground() { return new Alert(token, target, true); }
        boolean belongsTo(String owner, String workout) {
            return target != null && target.owner().equals(owner) && target.workoutId().equals(workout);
        }
        String kind() { return target == null ? "preview" : target.action() == null ? "rest" : "set"; }
    }
    private static RestReminderScheduler instance;

    private final Context context;
    private final AlarmManager alarms;
    private final KeyguardManager keyguard;
    private final PowerManager power;
    private final SharedPreferences storage;
    private final Handler handler = new Handler(Looper.getMainLooper());
    final RestReminderFeedback feedback;
    private final CountdownVoice timerVoice;
    private final CountdownVoice preparationVoice;
    private Ticket pending;
    private RestReminderTarget handled;
    private RestReminderTarget acknowledged;
    private final LinkedHashSet<String> handledSets = new LinkedHashSet<>();
    private Runnable clock;
    private AlarmMode armedAlarm = AlarmMode.NONE;
    private boolean confirmed;
    private Object resumedActivity;
    private boolean startingService;
    private RestReminderService service;
    private Alert waitingForService;
    private Alert ringing;
    private long ringsUntil;
    private FitnessRestReminderPlugin observer;

    // Bridge methods, Activity lifecycle, the service and AlarmManager receiver all use the main thread.
    static RestReminderScheduler get(Context context) {
        if (instance == null) instance = new RestReminderScheduler(context.getApplicationContext());
        return instance;
    }

    private RestReminderScheduler(Context context) {
        this.context = context;
        alarms = context.getSystemService(AlarmManager.class);
        keyguard = context.getSystemService(KeyguardManager.class);
        power = context.getSystemService(PowerManager.class);
        feedback = new RestReminderFeedback(context);
        CountdownVoice.Output voiceOutput = new CountdownVoice.Output() {
            @Override public void speak(int seconds, Object voice) {
                boolean background = !foreground();
                if (ringing == null && (!background || service != null)) feedback.speakCountdown(seconds, voice, background);
            }
            @Override public void stop(Object voice) { feedback.stopCountdownVoice(voice); }
        };
        timerVoice = new CountdownVoice(handler, voiceOutput);
        preparationVoice = new CountdownVoice(handler, voiceOutput);
        IntentFilter policy = new IntentFilter(AudioManager.RINGER_MODE_CHANGED_ACTION);
        policy.addAction(NotificationManager.ACTION_INTERRUPTION_FILTER_CHANGED);
        if (Build.VERSION.SDK_INT >= 28) policy.addAction(NotificationManager.ACTION_NOTIFICATION_CHANNEL_BLOCK_STATE_CHANGED);
        ContextCompat.registerReceiver(context, new BroadcastReceiver() {
            @Override
            public void onReceive(Context receiverContext, Intent intent) {
                if (ringing != null && (!feedback.deviceSettings().allowsFeedback()
                    || ringing.background() && !feedback.backgroundAllowed())) stopAlert(ringing.token());
                if (!feedback.deviceSettings().allowsSound() || !foreground() && !feedback.backgroundAllowed()) {
                    feedback.stopCountdownVoice(null);
                }
            }
        }, policy, ContextCompat.RECEIVER_NOT_EXPORTED);
        storage = context.getSharedPreferences("fitness-rest-reminder", Context.MODE_PRIVATE);
        try {
            String saved = storage.getString(PENDING, null);
            if (saved != null) {
                JSONObject data = new JSONObject(saved);
                pending = new Ticket(data.getString("token"), RestReminderTarget.read(data.getJSONObject("rest")));
            }
        } catch (JSONException invalid) {
            storage.edit().remove(PENDING).apply();
        }
    }

    void activityResumed(Object owner) {
        boolean returning = resumedActivity != owner;
        resumedActivity = owner;
        if (returning && pending != null && pending.rest().dueAt() <= System.currentTimeMillis()) deadline(pending.token(), false);
        if (pending != null && confirmed) refreshAlarm();
        refreshService();
    }

    void activityPaused(Object owner) {
        if (resumedActivity != owner) return;
        resumedActivity = null;
        refreshService();
        if (ringing == null || ringing.background()) return;
        if (ringing.target() == null || !feedback.backgroundAllowed()) {
            stopAlert(ringing.token());
        } else {
            ringing = ringing.inBackground();
            if (service != null) showRinging(service, ringing);
            else if (!startService()) stopAlert(ringing.token());
        }
    }

    void observe(FitnessRestReminderPlugin plugin) {
        observer = plugin;
    }

    void removeObserver(FitnessRestReminderPlugin plugin) {
        if (observer == plugin) observer = null;
    }

    JSObject alertState() {
        return new JSObject().put("alert", ringing == null ? JSONObject.NULL : new JSObject().put("id", ringing.token())
            .put("kind", ringing.kind()).put("endsAt", ringsUntil));
    }

    private void alertChanged() {
        if (observer != null) observer.alertChanged(alertState());
    }

    void sync(RestReminderTarget next, boolean fresh) {
        sync(next, fresh, false);
    }

    void sync(RestReminderTarget next, boolean fresh, boolean settleElapsed) {
        long now = System.currentTimeMillis();
        if (settleElapsed && pending != null && pending.rest().dueAt() <= now
            && (next == null || !pending.rest().sameRest(next))) {
            deadline(pending.token(), false);
        }
        if (next == null) {
            clearPending();
            if (ringing == null || !ringing.background()) {
                if (settleElapsed) feedback.clearPreviousNotifications();
                else feedback.clearNotification();
            }
        } else if (pending != null && pending.rest().sameRest(next)) {
            if (pending.rest().exact() != next.exact()) savePending(new Ticket(pending.token(), next));
            confirmed = true;
        } else {
            clearPending();
            if ((handled == null || !handled.sameRest(next)) && next.canStart(now, fresh, foreground())) {
                if (ringing == null || !ringing.background()) feedback.clearPreviousNotifications();
                savePending(new Ticket(UUID.randomUUID().toString(), next));
                confirmed = true;
            } else if (handled != null && !handled.sameRest(next)) {
                if (ringing == null || !ringing.background()) feedback.clearPreviousNotifications();
            }
        }
        if (pending != null) {
            armClock(pending);
            refreshAlarm();
        }
        refreshService();
    }

    void completeSet(RestReminderTarget set) {
        String key = set.owner() + "\u0000" + set.workoutId() + "\u0000" + set.stamp();
        if (!handledSets.add(key)) return;
        if (handledSets.size() > 64) handledSets.remove(handledSets.iterator().next());
        deliver(set, foreground(), false);
        refreshService();
    }

    RestReminderFeedback.Playback previewInApp() {
        if (!foreground() || ringing != null && ringing.target() != null) {
            return new RestReminderFeedback.Playback(false, false, feedback.deviceSettings());
        }
        return startAlert(new Alert(UUID.randomUUID().toString(), null, false), true);
    }

    boolean stopAlert(String token) {
        if (waitingForService != null && waitingForService.token().equals(token)) waitingForService = null;
        if (ringing == null || !ringing.token().equals(token)) return false;
        finishAlert(token, false);
        return true;
    }

    void clearAlerts() {
        waitingForService = null;
        preparationVoice.clear();
        timerVoice.clear();
        if (ringing != null) stopAlert(ringing.token());
    }

    void syncPreparationVoice(Long dueAt) {
        long now = System.currentTimeMillis();
        if (dueAt == null || dueAt <= now || dueAt - now > 3_000) preparationVoice.clear();
        else preparationVoice.arm(Long.toString(dueAt), dueAt - 3_000, dueAt);
    }

    void acknowledgeWorkout(String owner, String workout) {
        if (pending != null && pending.rest().owner().equals(owner) && pending.rest().workoutId().equals(workout)) {
            acknowledged = pending.rest();
        }
        if (waitingForService != null && waitingForService.belongsTo(owner, workout)) waitingForService = null;
        if (ringing != null && (ringing.target() == null || ringing.belongsTo(owner, workout))) stopAlert(ringing.token());
    }

    private boolean foreground() {
        return resumedActivity != null && power.isInteractive() && !keyguard.isKeyguardLocked();
    }

    private void savePending(Ticket next) {
        pending = next;
        try {
            String saved = new JSONObject().put("token", next.token()).put("rest", next.rest().toJson()).toString();
            // The receiver needs this snapshot even when Android restarts the process for the alarm.
            if (!storage.edit().putString(PENDING, saved).commit()) Log.w(TAG, "Unable to persist the workout rest timer");
        } catch (JSONException invalid) {
            throw new IllegalArgumentException(invalid);
        }
    }

    private void clearPending() {
        if (pending == null) return;
        cancelAlarm();
        timerVoice.clear();
        if (clock != null) handler.removeCallbacks(clock);
        clock = null;
        pending = null;
        confirmed = false;
        if (!storage.edit().remove(PENDING).commit()) Log.w(TAG, "Unable to clear the saved workout rest timer");
    }

    private void armClock(Ticket ticket) {
        if (clock != null) handler.removeCallbacks(clock);
        clock = () -> deadline(ticket.token(), false);
        handler.postDelayed(clock, Math.max(0, ticket.rest().dueAt() - System.currentTimeMillis()));
        timerVoice.arm(ticket.token(), ticket.rest().voiceStartsAt(), ticket.rest().dueAt());
    }

    void alarmReceived(Intent intent) {
        Uri data = intent.getData();
        if (data == null) return;
        if (RestReminderFeedback.STOP_SCHEME.equals(data.getScheme())) stopAlert(data.getSchemeSpecificPart());
        else if (DEADLINE_SCHEME.equals(data.getScheme())) deadline(data.getSchemeSpecificPart(), true);
    }

    private void deadline(String token, boolean fromAlarm) {
        Ticket current = pending;
        if (current == null || !current.token().equals(token)) return;
        long now = System.currentTimeMillis();
        RestReminderTarget rest = current.rest();
        if (rest.dueAt() > now) {
            armClock(current);
            return;
        }
        boolean inApp = foreground();
        boolean play = (!inApp || confirmed) && rest.canAlert(now, inApp)
            && (acknowledged == null || !acknowledged.sameRest(rest));
        // When there is no running service, the alarm receiver owns background delivery.
        if (play && !inApp && !fromAlarm && service == null && !startingService && armedAlarm != AlarmMode.NONE) return;
        boolean exactWake = fromAlarm && armedAlarm != AlarmMode.INEXACT && rest.exact()
            && (Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms());
        // Whichever of the alarm and process clock arrives first consumes the same ticket.
        handled = rest;
        clearPending();
        if (play) deliver(rest, inApp, exactWake);
        refreshService();
    }

    private void deliver(RestReminderTarget rest, boolean inApp, boolean exactWake) {
        waitingForService = null;
        String event = rest.action() == null ? "Workout rest deadline" : "Workout set completion";
        Log.d(TAG, event + (inApp ? " in app" : " in background"));
        Alert alert = new Alert(UUID.randomUUID().toString(), rest, !inApp);
        if (inApp) {
            startAlert(alert, true);
        } else if (feedback.backgroundAllowed()) {
            if (service != null) startBackground(alert, service);
            else if (startingService || exactWake && startService()) waitingForService = alert;
            else startBackground(alert, null);
        }
    }

    private void startBackground(Alert alert, RestReminderService activeService) {
        if (!feedback.backgroundAllowed()) return;
        boolean promoted = activeService != null && activeService.showAlert(alert.target(), alert.token());
        if (activeService != null && !promoted && service == activeService) stopService();
        var output = startAlert(alert, promoted || Build.VERSION.SDK_INT < 35);
        if (!output.sound() && !output.vibration()) {
            refreshService();
            feedback.postNotification(alert.target());
        } else if (!promoted) {
            feedback.postNotification(alert.target(), alert.token());
        }
    }

    private RestReminderFeedback.Playback startAlert(Alert alert, boolean requestFocus) {
        // The replacement owns the only player and vibration. An old completion callback is token guarded.
        Alert previous = ringing;
        ringing = null;
        if (previous != null && previous.background() && (!alert.background()
            || RestReminderFeedback.notificationId(previous.target()) != RestReminderFeedback.notificationId(alert.target()))) {
            feedback.cancelNotification(previous.target());
        }
        var output = feedback.play(alert.background(), requestFocus, () -> finishAlert(alert.token(), true));
        if (output.sound() || output.vibration()) {
            ringing = alert;
            ringsUntil = System.currentTimeMillis() + RestReminderPlayback.DURATION_MS;
            Log.d(TAG, "Workout timer alert started: kind=" + alert.kind() + " background=" + alert.background());
        }
        alertChanged();
        return output;
    }

    private void finishAlert(String token, boolean expired) {
        if (ringing == null || !ringing.token().equals(token)) return;
        Alert finished = ringing;
        ringing = null;
        feedback.stop();
        alertChanged();
        refreshService();
        if (finished.background()) {
            if (expired) feedback.postNotification(finished.target());
            else feedback.cancelNotification(finished.target());
        }
        Log.d(TAG, expired ? "Workout timer alert expired" : "Workout timer alert stopped");
    }

    private void showRinging(RestReminderService active, Alert alert) {
        if (!feedback.backgroundAllowed() || !active.showAlert(alert.target(), alert.token())) {
            stopAlert(alert.token());
            feedback.postNotification(alert.target());
        }
    }

    private PendingIntent alarmIntent(String token, int flags) {
        Intent intent = new Intent(context, RestReminderReceiver.class).setData(Uri.fromParts(DEADLINE_SCHEME, token, null));
        return PendingIntent.getBroadcast(context, 0, intent, flags | PendingIntent.FLAG_IMMUTABLE);
    }

    private void cancelAlarm() {
        PendingIntent intent = alarmIntent(pending.token(), PendingIntent.FLAG_NO_CREATE);
        if (intent != null) {
            alarms.cancel(intent);
            intent.cancel();
        }
        armedAlarm = AlarmMode.NONE;
    }

    private void refreshAlarm() {
        RestReminderTarget rest = pending.rest();
        if (!feedback.backgroundAllowed() || rest.dueAt() <= System.currentTimeMillis()) {
            cancelAlarm();
            return;
        }
        boolean exact = rest.exact() && (Build.VERSION.SDK_INT < 31 || alarms.canScheduleExactAlarms());
        if (armedAlarm == (exact ? AlarmMode.EXACT : AlarmMode.INEXACT)) return;
        PendingIntent intent = alarmIntent(pending.token(), PendingIntent.FLAG_UPDATE_CURRENT);
        if (exact) {
            try {
                alarms.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, rest.dueAt(), intent);
                armedAlarm = AlarmMode.EXACT;
                return;
            } catch (SecurityException revoked) {
                Log.w(TAG, "Exact alarm permission changed for the workout rest timer", revoked);
            }
        }
        alarms.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, rest.dueAt(), intent);
        armedAlarm = AlarmMode.INEXACT;
    }

    long serviceDueAt() {
        return pending != null && confirmed && armedAlarm != AlarmMode.NONE && feedback.backgroundAllowed()
            ? pending.rest().dueAt() : 0;
    }

    void serviceStarted(RestReminderService active) {
        startingService = false;
        service = active;
        Alert queued = waitingForService;
        waitingForService = null;
        if (queued != null) startBackground(queued, active);
        else if (ringing != null && ringing.background()) showRinging(active, ringing);
        refreshService();
    }

    void serviceStartFailed() {
        startingService = false;
        Alert waiting = waitingForService;
        waitingForService = null;
        if (waiting != null) startBackground(waiting, null);
        else if (ringing != null && ringing.background()) stopAlert(ringing.token());
    }

    void serviceDestroyed(RestReminderService stopped) {
        if (service != stopped) return;
        service = null;
        if (ringing != null && ringing.background()) stopAlert(ringing.token());
    }

    private void refreshService() {
        if (waitingForService != null || ringing != null && ringing.background() && service != null) return;
        long dueAt = serviceDueAt();
        if (dueAt <= System.currentTimeMillis()) {
            stopService();
        } else if (service != null) {
            service.updateDeadline(dueAt);
            service.keepVoiceAwake(!foreground() && pending != null && pending.rest().voiceStartsAt() > 0 ? dueAt : 0);
        } else if (foreground()) {
            startService();
        }
    }

    private boolean startService() {
        if (startingService) return true;
        Intent intent = new Intent(context, RestReminderService.class);
        try {
            startingService = (Build.VERSION.SDK_INT >= 26 ? context.startForegroundService(intent) : context.startService(intent)) != null;
        } catch (IllegalStateException | SecurityException unavailable) {
            Log.w(TAG, "Unable to keep the workout rest timer active in the background", unavailable);
        }
        return startingService;
    }

    private void stopService() {
        if (service == null) return;
        RestReminderService stopping = service;
        service = null;
        stopping.stop();
        // A queued start must still enter the foreground before stopping.
    }
}
