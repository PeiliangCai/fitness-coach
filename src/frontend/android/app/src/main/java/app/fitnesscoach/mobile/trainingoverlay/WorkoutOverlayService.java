package app.fitnesscoach.mobile.trainingoverlay;

import android.app.AppOpsManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ServiceInfo;
import android.content.res.Configuration;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.util.Log;
import android.view.WindowManager;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import app.fitnesscoach.mobile.MainActivity;
import app.fitnesscoach.mobile.R;

public final class WorkoutOverlayService extends Service {
    private static final String CHANNEL_ID = "training-overlay";
    private static final int NOTIFICATION_ID = 0x4657434F;
    private static final String TAG = "WorkoutOverlay";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable refresh = this::refresh;
    private final AppOpsManager.OnOpChangedListener permissionListener = (op, pkg) -> handler.post(refresh);
    private final BroadcastReceiver screenListener = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            refresh();
        }
    };
    private WorkoutOverlayController controller;
    private WorkoutOverlayPanel panel;
    private AppOpsManager appOps;

    @Override
    public void onCreate() {
        super.onCreate();
        controller = WorkoutOverlayController.get(this);
        IntentFilter screenEvents = new IntentFilter(Intent.ACTION_SCREEN_OFF);
        screenEvents.addAction(Intent.ACTION_SCREEN_ON);
        screenEvents.addAction(Intent.ACTION_USER_PRESENT);
        ContextCompat.registerReceiver(this, screenListener, screenEvents, ContextCompat.RECEIVER_NOT_EXPORTED);
        appOps = getSystemService(AppOpsManager.class);
        appOps.startWatchingMode(AppOpsManager.OPSTR_SYSTEM_ALERT_WINDOW, getPackageName(), permissionListener);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        try {
            // A clear or a second sync may have arrived since startForegroundService was accepted.
            // Acknowledge the Android start first, then look up the current session.
            Notification notification = foregroundNotification();
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(NOTIFICATION_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            } else {
                startForeground(NOTIFICATION_ID, notification);
            }
        } catch (IllegalStateException | SecurityException unavailable) {
            Log.w(TAG, "Unable to enter the foreground for the workout overlay", unavailable);
            controller.serviceStartFailed();
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        controller.serviceStarted(this);
        return START_NOT_STICKY;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public void onConfigurationChanged(Configuration configuration) {
        super.onConfigurationChanged(configuration);
        refresh();
    }

    @Override
    public void onDestroy() {
        appOps.stopWatchingMode(permissionListener);
        unregisterReceiver(screenListener);
        clearPresentation();
        controller.serviceDestroyed(this);
        super.onDestroy();
    }

    boolean present(WorkoutOverlayState.Presentation workout, boolean windowVisible, long millisUntilExpiry) {
        handler.removeCallbacks(refresh);
        if (!windowVisible) {
            if (panel != null) panel.hide();
            handler.postDelayed(refresh, millisUntilExpiry);
            return true;
        }
        try {
            if (panel == null) {
                panel = new WorkoutOverlayPanel(this, () -> controller.openFromWindow(this), () -> controller.dismiss(this));
            }
            if (!panel.show(workout)) return false;
        } catch (WindowManager.InvalidDisplayException | SecurityException unavailable) {
            return false;
        }
        handler.postDelayed(refresh, workout.nextUpdateMs());
        return true;
    }

    void stop() {
        clearPresentation();
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    private void refresh() {
        controller.serviceRefresh(this);
    }

    private void clearPresentation() {
        handler.removeCallbacks(refresh);
        if (panel != null) {
            panel.hide();
            panel = null;
        }
    }

    private Notification foregroundNotification() {
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(CHANNEL_ID, getString(R.string.workout_overlay_title),
                NotificationManager.IMPORTANCE_LOW);
            channel.setSound(null, null);
            channel.enableVibration(false);
            channel.setShowBadge(false);
            channel.setLockscreenVisibility(Notification.VISIBILITY_SECRET);
            getSystemService(NotificationManager.class).createNotificationChannel(channel);
        }
        Intent launcher = new Intent(this, MainActivity.class).setAction(Intent.ACTION_MAIN)
            .addCategory(Intent.CATEGORY_LAUNCHER)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent openApp = PendingIntent.getActivity(this, NOTIFICATION_ID, launcher, PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL_ID)
            .setContentTitle(getString(R.string.workout_overlay_running))
            .setSmallIcon(R.drawable.ic_stat_training)
            .setContentIntent(openApp)
            .setOngoing(true)
            .setSilent(true)
            .setOnlyAlertOnce(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setVisibility(NotificationCompat.VISIBILITY_SECRET)
            .setShowWhen(false)
            .build();
    }
}
