package app.fitnesscoach.mobile.restreminder;

import android.app.NotificationManager;
import android.media.AudioManager;

record RestReminderDeviceSettings(
    int ringerMode, int interruptionFilter, int volume, boolean streamMuted,
    boolean hasVibrator, boolean vibrationPermitted
) {
    String deviceMode() {
        if (doNotDisturb()) return "dnd";
        return switch (ringerMode) {
            case AudioManager.RINGER_MODE_SILENT -> "silent";
            case AudioManager.RINGER_MODE_VIBRATE -> "vibrate";
            default -> "normal";
        };
    }

    private boolean doNotDisturb() {
        return interruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL
            && interruptionFilter != NotificationManager.INTERRUPTION_FILTER_UNKNOWN;
    }

    boolean allowsFeedback() {
        return !doNotDisturb() && ringerMode != AudioManager.RINGER_MODE_SILENT;
    }

    boolean volumeMuted() {
        return streamMuted || volume == 0;
    }

    boolean allowsSound() {
        return allowsFeedback() && !volumeMuted();
    }

    boolean allowsVibration() {
        return allowsFeedback() && hasVibrator && vibrationPermitted;
    }
}
