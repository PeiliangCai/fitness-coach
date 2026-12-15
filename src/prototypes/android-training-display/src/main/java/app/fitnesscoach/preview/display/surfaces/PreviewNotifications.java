package app.fitnesscoach.preview.display.surfaces;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;

import app.fitnesscoach.preview.display.R;
import app.fitnesscoach.preview.display.session.PreviewSession;
import app.fitnesscoach.preview.display.session.PreviewSession.Mode;
import app.fitnesscoach.preview.display.session.PreviewSession.Phase;

public final class PreviewNotifications {
    public static final int DISPLAY_ID = 1;
    public static final String TIMER_CHANNEL = "training_display_timer";
    private static final String OVERLAY_CHANNEL = "training_display_overlay";

    private final Context context;
    private final NotificationManager manager;

    public PreviewNotifications(Context context) {
        this.context = context;
        manager = context.getSystemService(NotificationManager.class);
        createChannel(TIMER_CHANNEL, "训练计时");
        createChannel(OVERLAY_CHANNEL, "小窗运行状态");
    }

    private void createChannel(String id, String title) {
        NotificationChannel channel = new NotificationChannel(id, title, NotificationManager.IMPORTANCE_LOW);
        channel.setSound(null, null);
        channel.enableVibration(false);
        channel.enableLights(false);
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);
    }

    public static boolean timerChannelBlocked(Context context) {
        NotificationChannel channel = context.getSystemService(NotificationManager.class)
                .getNotificationChannel(TIMER_CHANNEL);
        return channel != null && channel.getImportance() == NotificationManager.IMPORTANCE_NONE;
    }

    public Notification build(PreviewSession session, long now, PendingIntent open, PendingIntent end) {
        boolean overlay = session.mode == Mode.OVERLAY;
        Notification.Builder builder = new Notification.Builder(context, overlay ? OVERLAY_CHANNEL : TIMER_CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_timer)
                .setContentIntent(open)
                .setDeleteIntent(end)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setShowWhen(false)
                .setLocalOnly(true)
                .addAction(new Notification.Action.Builder(null, "结束演示", end).build());
        if (android.os.Build.VERSION.SDK_INT >= 31) {
            builder.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        }
        if (overlay) {
            builder.setContentTitle("跨应用小窗运行中").setContentText("点此回到训练显示对比");
            return builder.build();
        }

        Phase phase = session.phaseAt(now);
        builder.setContentTitle(phase.label + " · " + PreviewSession.EXERCISE);
        String details = PreviewSession.SET_DETAILS;
        if (phase == Phase.REST_FINISHED) {
            builder.setContentText("可以继续训练 · " + details);
        } else {
            boolean countdown = phase == Phase.REST;
            long timerOffset = countdown ? session.restDeadline() - now : -session.trainingMillis(now);
            builder.setContentText(details)
                    .setShowWhen(true)
                    .setWhen(System.currentTimeMillis() + timerOffset)
                    .setUsesChronometer(true)
                    .setChronometerCountDown(countdown);
        }
        return builder.build();
    }

    public void update(Notification notification) {
        manager.notify(DISPLAY_ID, notification);
    }
}
