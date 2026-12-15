package app.fitnesscoach.mobile.restreminder;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.AudioManager;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.os.Vibrator;
import android.os.VibratorManager;
import android.util.Log;
import androidx.core.app.NotificationCompat;
import app.fitnesscoach.mobile.MainActivity;
import app.fitnesscoach.mobile.R;
import com.capacitorjs.plugins.localnotifications.LocalNotificationManager;
import com.getcapacitor.JSObject;

final class RestReminderFeedback {
    record Playback(boolean sound, boolean vibration, RestReminderDeviceSettings device) {}
    static final String CHANNEL = "training-rest";
    static final int NOTIFICATION_ID = 0x4652434B;
    static final int SET_NOTIFICATION_ID = 0x46524341;
    static final String STOP_SCHEME = "fitness-rest-stop";
    static final String ALERT_TOKEN = "app.fitnesscoach.mobile.restreminder.ALERT_TOKEN";
    private static final String TAG = "RestReminder";

    private final Context context;
    private final NotificationManager notifications;
    private final AudioManager audio;
    private final Vibrator vibrator;
    private final RestReminderPlayback playback;
    private long postedAt = Long.MIN_VALUE / 2;

    RestReminderFeedback(Context context) {
        this.context = context;
        notifications = context.getSystemService(NotificationManager.class);
        audio = context.getSystemService(AudioManager.class);
        vibrator = defaultVibrator(context);
        playback = new RestReminderPlayback(context, audio, vibrator);
        if (Build.VERSION.SDK_INT >= 26 && notifications.getNotificationChannel(CHANNEL) == null) {
            String channelName = context.getString(R.string.rest_reminder_channel, context.getString(R.string.app_name));
            NotificationChannel channel = new NotificationChannel(CHANNEL, channelName, NotificationManager.IMPORTANCE_HIGH);
            channel.enableVibration(true);
            channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
            notifications.createNotificationChannel(channel);
        }
    }

    private static Vibrator defaultVibrator(Context context) {
        if (Build.VERSION.SDK_INT >= 31) {
            VibratorManager manager = context.getSystemService(VibratorManager.class);
            if (manager != null) return manager.getDefaultVibrator();
        }
        return context.getSystemService(Vibrator.class);
    }

    private NotificationChannel channel() {
        return Build.VERSION.SDK_INT >= 26 ? notifications.getNotificationChannel(CHANNEL) : null;
    }

    private boolean channelEnabled(NotificationChannel channel) {
        return channel == null || channel.getImportance() > NotificationManager.IMPORTANCE_NONE;
    }

    private boolean channelAudible(NotificationChannel channel) {
        return channel == null || channel.getImportance() >= NotificationManager.IMPORTANCE_DEFAULT;
    }

    private boolean soundEnabled(NotificationChannel channel) {
        return channelAudible(channel) && (channel == null || channel.getSound() != null);
    }

    RestReminderDeviceSettings deviceSettings() {
        int stream = RestReminderPlayback.STREAM;
        return new RestReminderDeviceSettings(audio.getRingerMode(), notifications.getCurrentInterruptionFilter(),
            audio.getStreamVolume(stream), audio.isStreamMute(stream),
            vibrator != null && vibrator.hasVibrator(),
            context.checkSelfPermission(Manifest.permission.VIBRATE) == PackageManager.PERMISSION_GRANTED);
    }

    JSObject status() {
        return status(deviceSettings());
    }

    JSObject status(RestReminderDeviceSettings device) {
        NotificationChannel channel = channel();
        boolean channelVibration = device.hasVibrator() && channelAudible(channel) && (channel == null || channel.shouldVibrate());
        return new JSObject().put("channelSettings", Build.VERSION.SDK_INT >= 26)
            .put("channelEnabled", channelEnabled(channel)).put("soundEnabled", soundEnabled(channel))
            .put("channelAudible", channelAudible(channel)).put("hasVibrator", device.hasVibrator())
            .put("vibrationEnabled", channelVibration).put("deviceMode", device.deviceMode())
            .put("volumeKind", RestReminderPlayback.STREAM == AudioManager.STREAM_ALARM ? "alarm" : "media")
            .put("volumeMuted", device.volumeMuted());
    }

    boolean backgroundAllowed() {
        return notifications.areNotificationsEnabled() && channelEnabled(channel());
    }

    Playback play(boolean background, boolean canRequestFocus, Runnable finished) {
        RestReminderDeviceSettings device = deviceSettings();
        NotificationChannel channel = background ? channel() : null;
        boolean allowed = !background || backgroundAllowed();
        boolean sound = allowed && canRequestFocus && device.allowsSound() && soundEnabled(channel);
        boolean vibration = allowed && device.allowsVibration() && channelAudible(channel) && (channel == null || channel.shouldVibrate());
        var output = playback.start(sound, vibration, finished);
        Log.d(TAG, "Workout timer feedback: mode=" + device.deviceMode() + " volumeMuted=" + device.volumeMuted()
            + " background=" + background + " soundStarted=" + output.sound() + " vibrationRequested=" + output.vibration());
        return new Playback(output.sound(), output.vibration(), device);
    }

    void stop() {
        playback.stop();
    }

    void speakCountdown(int seconds, Object voice, boolean background) {
        if (!deviceSettings().allowsSound() || background && (!backgroundAllowed() || !soundEnabled(channel()))) return;
        int recording = switch (seconds) {
            case 3 -> R.raw.training_voice_3;
            case 2 -> R.raw.training_voice_2;
            case 1 -> R.raw.training_voice_1;
            default -> throw new IllegalArgumentException("Only the last three seconds can be spoken");
        };
        if (playback.speak(recording, voice)) Log.d(TAG, "Workout countdown voice " + seconds + " background=" + background);
    }

    void stopCountdownVoice(Object voice) {
        playback.stopVoice(voice);
    }

    static int notificationId(RestReminderTarget rest) {
        return rest.action() == null ? NOTIFICATION_ID : SET_NOTIFICATION_ID;
    }

    void postNotification(RestReminderTarget rest) {
        postNotification(rest, null);
    }

    void postNotification(RestReminderTarget rest, String token) {
        if (!backgroundAllowed()) return;
        try {
            notifications.notify(notificationId(rest), resultNotification(rest, token));
            postedAt = SystemClock.elapsedRealtime();
            Log.d(TAG, rest.action() == null ? "Workout rest notification posted" : "Workout set notification posted");
        } catch (SecurityException revoked) {
            Log.w(TAG, "Notification permission changed before the workout timer alert", revoked);
        }
    }

    void cancelNotification(RestReminderTarget rest) {
        notifications.cancel(notificationId(rest));
    }

    Notification resultNotification(RestReminderTarget rest, String token) {
        boolean completedSet = rest.action() != null;
        int id = notificationId(rest);
        String title = context.getString(completedSet ? R.string.set_reminder_finished : R.string.rest_reminder_finished);
        String body = completedSet ? context.getString(R.string.set_reminder_action, rest.action())
            : context.getString(R.string.rest_reminder_next_set);
        JSObject extra = new JSObject().put("app", "fitness-coach").put("kind", completedSet ? "set" : "rest").put("owner", rest.owner())
            .put("key", rest.workoutId()).put("stamp", rest.stamp()).put("trainingAlert", true);
        JSObject payload = new JSObject().put("id", id).put("title", title).put("body", body).put("extra", extra);
        Intent open = new Intent(context, MainActivity.class).setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP)
            .putExtra(LocalNotificationManager.NOTIFICATION_INTENT_KEY, id)
            .putExtra(LocalNotificationManager.ACTION_INTENT_KEY, "tap")
            .putExtra(LocalNotificationManager.NOTIFICATION_OBJ_INTENT_KEY, payload.toString());
        if (token != null) open.putExtra(ALERT_TOKEN, token).setData(Uri.fromParts("fitness-rest-open", token, null));
        PendingIntent content = PendingIntent.getActivity(context, id, open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        NotificationCompat.Builder result = new NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_training).setContentTitle(title).setContentText(body).setContentIntent(content)
            .setCategory(NotificationCompat.CATEGORY_REMINDER).setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setAutoCancel(true).setPriority(NotificationCompat.PRIORITY_HIGH).setSilent(true);
        if (token != null) {
            Intent dismiss = new Intent(context, RestReminderReceiver.class).setData(Uri.fromParts(STOP_SCHEME, token, null));
            PendingIntent stop = PendingIntent.getBroadcast(context, id, dismiss, PendingIntent.FLAG_IMMUTABLE);
            result.addAction(0, context.getText(R.string.rest_reminder_stop), stop).setDeleteIntent(stop)
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE);
        }
        return result.build();
    }

    void clearPreviousNotifications() {
        if (SystemClock.elapsedRealtime() - postedAt > RestReminderTarget.FOREGROUND_GRACE_MS) clearNotification();
    }

    void clearNotification() {
        notifications.cancel(NOTIFICATION_ID);
        notifications.cancel(SET_NOTIFICATION_ID);
    }
}
