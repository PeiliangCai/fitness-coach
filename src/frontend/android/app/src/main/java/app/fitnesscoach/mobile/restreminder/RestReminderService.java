package app.fitnesscoach.mobile.restreminder;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import app.fitnesscoach.mobile.MainActivity;
import app.fitnesscoach.mobile.R;

public final class RestReminderService extends Service {
    static final int NOTIFICATION_ID = 0x46524354;
    private static final String CHANNEL = "training-rest-countdown";
    private static final long MAX_VOICE_WAKE_MS = 5 * 60_000L;
    private RestReminderScheduler scheduler;
    private long displayedDeadline;
    private int displayedId;
    private PowerManager.WakeLock voiceWakeLock;
    private long voiceWakeDeadline;

    @Override
    public void onCreate() {
        super.onCreate();
        scheduler = RestReminderScheduler.get(this);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, getString(R.string.rest_reminder_countdown),
                NotificationManager.IMPORTANCE_LOW);
            channel.setSound(null, null);
            channel.setShowBadge(false);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
            getSystemService(NotificationManager.class).createNotificationChannel(channel);
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        // Acknowledge even a queued Android start whose timer has since been cancelled.
        if (!showCountdown(scheduler.serviceDueAt())) {
            scheduler.serviceStartFailed();
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        scheduler.serviceStarted(this);
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        keepVoiceAwake(0);
        scheduler.serviceDestroyed(this);
        super.onDestroy();
    }

    void stop() {
        keepVoiceAwake(0);
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    void keepVoiceAwake(long dueAt) {
        if (voiceWakeDeadline == dueAt) return;
        voiceWakeDeadline = dueAt;
        if (voiceWakeLock != null && voiceWakeLock.isHeld()) voiceWakeLock.release();
        long remaining = dueAt - System.currentTimeMillis();
        if (remaining <= 0 || remaining > MAX_VOICE_WAKE_MS) return;
        // Keep only an authorized, running background timer awake. Longer timers keep the alarm fallback.
        try {
            if (voiceWakeLock == null) {
                voiceWakeLock = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,
                    "fitnesscoach:countdownVoice");
                voiceWakeLock.setReferenceCounted(false);
            }
            voiceWakeLock.acquire(remaining + 250);
        } catch (SecurityException unavailable) {
            Log.w("RestReminder", "Unable to keep the workout countdown awake", unavailable);
        }
    }

    void updateDeadline(long dueAt) {
        if (displayedId == NOTIFICATION_ID && dueAt == displayedDeadline) return;
        showCountdown(dueAt);
    }

    boolean showAlert(RestReminderTarget target, String token) {
        return showForeground(RestReminderFeedback.notificationId(target), scheduler.feedback.resultNotification(target, token), true);
    }

    private boolean showCountdown(long dueAt) {
        if (!showForeground(NOTIFICATION_ID, countdownNotification(dueAt), false)) return false;
        displayedDeadline = dueAt;
        return true;
    }

    private boolean showForeground(int id, Notification notification, boolean playing) {
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                int type = playing ? ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK : ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE;
                startForeground(id, notification, type);
            } else {
                startForeground(id, notification);
            }
            displayedId = id;
            return true;
        } catch (IllegalStateException | SecurityException unavailable) {
            Log.w("RestReminder", "Unable to enter the foreground for the workout timer", unavailable);
            return false;
        }
    }

    private Notification countdownNotification(long dueAt) {
        Intent activity = new Intent(this, MainActivity.class).setAction(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_LAUNCHER).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent open = PendingIntent.getActivity(this, NOTIFICATION_ID, activity, PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setContentTitle(getString(R.string.rest_reminder_countdown)).setSmallIcon(R.drawable.ic_stat_training)
            .setContentIntent(open).setOngoing(true).setSilent(true).setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW).setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setShowWhen(dueAt > 0).setWhen(dueAt).setUsesChronometer(dueAt > 0).setChronometerCountDown(true)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE).build();
    }
}
