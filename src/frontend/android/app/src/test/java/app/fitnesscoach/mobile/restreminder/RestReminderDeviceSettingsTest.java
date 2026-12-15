package app.fitnesscoach.mobile.restreminder;

import static android.app.NotificationManager.INTERRUPTION_FILTER_ALARMS;
import static android.app.NotificationManager.INTERRUPTION_FILTER_ALL;
import static android.app.NotificationManager.INTERRUPTION_FILTER_NONE;
import static android.app.NotificationManager.INTERRUPTION_FILTER_PRIORITY;
import static android.app.NotificationManager.INTERRUPTION_FILTER_UNKNOWN;
import static android.media.AudioManager.RINGER_MODE_NORMAL;
import static android.media.AudioManager.RINGER_MODE_SILENT;
import static android.media.AudioManager.RINGER_MODE_VIBRATE;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

public class RestReminderDeviceSettingsTest {
    @Test
    public void vibrateModeAllowsBothAtEvenTheLowestNonZeroAlarmVolume() {
        var device = new RestReminderDeviceSettings(RINGER_MODE_VIBRATE, INTERRUPTION_FILTER_ALL, 1, false, true, true);

        assertEquals("vibrate", device.deviceMode());
        assertFalse(device.volumeMuted());
        assertTrue(device.allowsSound());
        assertTrue(device.allowsVibration());
    }

    @Test
    public void mutingTheAlarmStreamLeavesVibrationAvailable() {
        var zeroVolume = new RestReminderDeviceSettings(RINGER_MODE_VIBRATE, INTERRUPTION_FILTER_ALL, 0, false, true, true);
        var mutedStream = new RestReminderDeviceSettings(RINGER_MODE_NORMAL, INTERRUPTION_FILTER_ALL, 3, true, true, true);

        for (var device : new RestReminderDeviceSettings[] {zeroVolume, mutedStream}) {
            assertTrue(device.volumeMuted());
            assertFalse(device.allowsSound());
            assertTrue(device.allowsVibration());
        }
    }

    @Test
    public void silentAndAllDoNotDisturbModesSuppressBothOutputs() {
        var silent = new RestReminderDeviceSettings(RINGER_MODE_SILENT, INTERRUPTION_FILTER_ALL, 8, false, true, true);
        assertEquals("silent", silent.deviceMode());
        assertFalse(silent.allowsSound());
        assertFalse(silent.allowsVibration());

        for (int filter : new int[] {INTERRUPTION_FILTER_PRIORITY, INTERRUPTION_FILTER_ALARMS, INTERRUPTION_FILTER_NONE}) {
            var dnd = new RestReminderDeviceSettings(RINGER_MODE_VIBRATE, filter, 8, false, true, true);
            assertEquals("dnd", dnd.deviceMode());
            assertFalse(dnd.allowsSound());
            assertFalse(dnd.allowsVibration());
        }
    }

    @Test
    public void missingVibratorOrPermissionDoesNotBlockRingingModeSound() {
        var noVibrator = new RestReminderDeviceSettings(RINGER_MODE_NORMAL, INTERRUPTION_FILTER_ALL, 3, false, false, true);
        var noPermission = new RestReminderDeviceSettings(RINGER_MODE_NORMAL, INTERRUPTION_FILTER_ALL, 3, false, true, false);

        for (var device : new RestReminderDeviceSettings[] {noVibrator, noPermission}) {
            assertEquals("normal", device.deviceMode());
            assertTrue(device.allowsSound());
            assertFalse(device.allowsVibration());
        }
    }

    @Test
    public void unknownInterruptionFilterKeepsTheRingerModeInEffect() {
        var device = new RestReminderDeviceSettings(RINGER_MODE_NORMAL, INTERRUPTION_FILTER_UNKNOWN, 3, false, true, true);

        assertEquals("normal", device.deviceMode());
        assertTrue(device.allowsSound());
        assertTrue(device.allowsVibration());
    }
}
