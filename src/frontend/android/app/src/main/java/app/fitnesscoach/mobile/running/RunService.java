package app.fitnesscoach.mobile.running;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import androidx.core.app.NotificationCompat;
import app.fitnesscoach.mobile.MainActivity;
import app.fitnesscoach.mobile.R;

public final class RunService extends Service {
    static final String TOKEN = "fitness-run-token";
    private static final String CHANNEL = "fitness-run-location";
    private static final int NOTIFICATION_ID = 0x4657524E;
    private final Handler main = new Handler(Looper.getMainLooper());
    private RunController controller;
    private int latestStartId;

    @Override
    public void onCreate() {
        super.onCreate();
        controller = RunController.get(this);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        latestStartId = startId;
        if (intent == null || !intent.hasExtra(TOKEN)) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        long token = intent.getLongExtra(TOKEN, 0);
        try {
            Notification notification = notification();
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
            controller.serviceReady(this, startId, token);
        } catch (IllegalStateException | SecurityException unavailable) {
            controller.serviceFailed(token);
            stopSelf(startId);
        }
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onDestroy() {
        controller.serviceDestroyed(this);
        super.onDestroy();
    }

    void stop(int startId) {
        main.post(() -> {
            if (startId != latestStartId) return;
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf(startId);
        });
    }

    private Notification notification() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, getString(R.string.run_notification_channel),
                NotificationManager.IMPORTANCE_LOW);
            channel.setShowBadge(false);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PUBLIC);
            getSystemService(NotificationManager.class).createNotificationChannel(channel);
        }
        Intent launcher = new Intent(this, MainActivity.class).setAction(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_LAUNCHER).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent openApp = PendingIntent.getActivity(this, NOTIFICATION_ID, launcher, PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setContentTitle(getString(R.string.run_notification_title))
            .setContentText(getString(R.string.run_notification_text))
            .setSmallIcon(R.drawable.ic_stat_run)
            .setContentIntent(openApp)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setShowWhen(false)
            .build();
    }
}
