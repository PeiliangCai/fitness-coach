package app.fitnesscoach.preview.display.session;

import android.app.Notification;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.res.Configuration;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;
import android.view.WindowManager;

import app.fitnesscoach.preview.display.MainActivity;
import app.fitnesscoach.preview.display.session.PreviewSession.Mode;
import app.fitnesscoach.preview.display.session.PreviewSession.Phase;
import app.fitnesscoach.preview.display.surfaces.OverlayPanel;
import app.fitnesscoach.preview.display.surfaces.PreviewNotifications;

public final class PreviewService extends Service {
    private static final String TRAIN = "preview.train";
    private static final String REST = "preview.rest";
    private static final String END = "preview.end";
    private static final String OVERLAY = "overlay";
    private static final String DISPLAY_TOKEN = "displayToken";
    private static final String LOG_TAG = "TrainingDisplayPreview";

    // Both components run in the same process and use this state only on the main thread.
    private static PreviewService instance;
    private static boolean activityVisible;
    private static String failure;
    private static int nextDisplayToken;

    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable tick = this::refresh;
    private PreviewNotifications notifications;
    private PendingIntent openIntent;
    private PendingIntent endIntent;
    private int displayToken;
    private PreviewSession session;
    private Phase publishedPhase;
    private OverlayPanel overlay;

    public static boolean hasAccess(Context context, Mode mode) {
        if (mode == Mode.OVERLAY) {
            return Settings.canDrawOverlays(context);
        }
        return context.getSystemService(NotificationManager.class).areNotificationsEnabled()
                && !PreviewNotifications.timerChannelBlocked(context);
    }

    public static PreviewSession currentSession() {
        return instance == null ? null : instance.session;
    }

    public static String failure() {
        return failure;
    }

    public static void setActivityVisible(boolean visible) {
        activityVisible = visible;
        if (instance != null && instance.session != null) {
            instance.refreshOverlay(SystemClock.elapsedRealtime());
        }
    }

    public static void begin(Context activity, Mode mode, Phase phase) {
        failure = null;
        Intent command = new Intent(activity, PreviewService.class)
                .setAction(phase == Phase.TRAINING ? TRAIN : REST)
                .putExtra(OVERLAY, mode == Mode.OVERLAY);
        try {
            activity.startForegroundService(command);
        } catch (IllegalStateException | SecurityException error) {
            Log.w(LOG_TAG, "Unable to start display preview", error);
            failure = "演示未能启动，请在此页面重试。";
        }
    }

    public static void end(Context context) {
        failure = null;
        if (instance != null) {
            instance.clearPresentation();
        }
        context.stopService(new Intent(context, PreviewService.class));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        instance = this;
        notifications = new PreviewNotifications(this);
        openIntent = PendingIntent.getActivity(this, 0, MainActivity.openIntent(this), PendingIntent.FLAG_IMMUTABLE);
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? null : intent.getAction();
        if (END.equals(action)) {
            if (session == null) {
                stopSelf(startId);
            } else if (intent.getIntExtra(DISPLAY_TOKEN, 0) == displayToken) {
                finish(null);
            }
            return START_NOT_STICKY;
        }
        if (!TRAIN.equals(action) && !REST.equals(action)) {
            finish(null);
            return START_NOT_STICKY;
        }

        Mode mode = intent.getBooleanExtra(OVERLAY, false) ? Mode.OVERLAY : Mode.NOTIFICATION;
        Phase phase = TRAIN.equals(action) ? Phase.TRAINING : Phase.REST;
        long now = SystemClock.elapsedRealtime();
        if (session != null && session.mode != mode) {
            clearPresentation();
        }
        if (endIntent == null) {
            displayToken = ++nextDisplayToken;
            Intent end = new Intent(this, PreviewService.class).setAction(END).putExtra(DISPLAY_TOKEN, displayToken);
            endIntent = PendingIntent.getService(this, displayToken, end, PendingIntent.FLAG_IMMUTABLE);
        }
        session = PreviewSession.start(mode, phase, now, session);
        try {
            // Promote even if the setting changed between the tap and delivery of the command.
            Notification notification = notifications.build(session, now, openIntent, endIntent);
            if (Build.VERSION.SDK_INT >= 29) {
                int type = Build.VERSION.SDK_INT >= 34
                        ? ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE : ServiceInfo.FOREGROUND_SERVICE_TYPE_NONE;
                startForeground(PreviewNotifications.DISPLAY_ID, notification, type);
            } else {
                startForeground(PreviewNotifications.DISPLAY_ID, notification);
            }
        } catch (IllegalStateException | SecurityException error) {
            Log.w(LOG_TAG, "Unable to promote display preview", error);
            finish("后台显示未能启动，请重试。");
            return START_NOT_STICKY;
        }

        publishedPhase = session.phaseAt(now);
        handler.removeCallbacks(tick);
        refresh();
        return START_NOT_STICKY;
    }

    private void refresh() {
        if (session == null) {
            return;
        }
        if (!hasAccess(this, session.mode)) {
            finish("显示权限已关闭，演示已结束。");
            return;
        }

        long now = SystemClock.elapsedRealtime();
        Phase phase = session.phaseAt(now);
        if (session.mode == Mode.NOTIFICATION && publishedPhase != phase) {
            publishedPhase = phase;
            notifications.update(notifications.build(session, now, openIntent, endIntent));
        }
        refreshOverlay(now);
        if (session != null) {
            long delay = phase == Phase.REST ? Math.min(1000, session.restDeadline() - now) : 1000;
            handler.postDelayed(tick, delay);
        }
    }

    private void refreshOverlay(long now) {
        if (session == null || session.mode != Mode.OVERLAY || activityVisible) {
            if (overlay != null) {
                overlay.hide();
            }
            return;
        }
        try {
            if (overlay == null) {
                overlay = new OverlayPanel(this, () -> startActivity(MainActivity.openIntent(this)), () -> finish(null));
            }
            if (overlay.show(session, now)) {
                return;
            }
        } catch (WindowManager.InvalidDisplayException | SecurityException error) {
            Log.w(LOG_TAG, "Unable to attach display preview overlay", error);
        }
        finish("小窗未能显示，请检查系统悬浮窗权限。");
    }

    private void finish(String message) {
        failure = message;
        clearPresentation();
        stopSelf();
    }

    private void clearPresentation() {
        handler.removeCallbacks(tick);
        session = null;
        if (overlay != null) {
            overlay.hide();
            overlay = null;
        }
        stopForeground(STOP_FOREGROUND_REMOVE);
        if (endIntent != null) {
            endIntent.cancel();
            endIntent = null;
        }
    }

    @Override
    public void onConfigurationChanged(Configuration newConfiguration) {
        super.onConfigurationChanged(newConfiguration);
        if (overlay != null) {
            overlay.reposition();
        }
    }

    @Override
    public void onDestroy() {
        clearPresentation();
        if (instance == this) {
            instance = null;
        }
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }
}
