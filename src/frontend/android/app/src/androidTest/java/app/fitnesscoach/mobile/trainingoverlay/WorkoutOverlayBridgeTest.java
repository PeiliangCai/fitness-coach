package app.fitnesscoach.mobile.trainingoverlay;

import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.provider.Settings;
import android.view.WindowManager;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.json.JSONObject;
import org.junit.Test;
import org.junit.runner.RunWith;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

@RunWith(AndroidJUnit4.class)
public class WorkoutOverlayBridgeTest {
    @Test
    public void readsRealRestAndRepetitionRange() throws Exception {
        long start = 1_800_000_000_000L;
        JSONObject payload = new JSONObject()
            .put("workoutId", "workout")
            .put("ownerScope", "account")
            .put("phase", "rest")
            .put("exerciseName", "杠铃深蹲")
            .put("setNumber", 2)
            .put("targetSets", 3)
            .put("weightKg", 45.5)
            .put("reps", JSONObject.NULL)
            .put("repsMin", 8)
            .put("repsMax", 12)
            .put("startedAt", start)
            .put("dueAt", start + 90_000);
        var session = FitnessWorkoutOverlayPlugin.readSession(payload);
        assertEquals("account", session.workout().ownerScope());
        assertEquals(WorkoutOverlayState.Phase.REST, session.phase());
        assertEquals(2, session.setNumber());
        assertEquals(Long.valueOf(3), session.targetSets());
        assertEquals(Double.valueOf(45.5), session.weightKg());
        assertNull(session.reps());
        assertEquals(Long.valueOf(8), session.repsMin());
        assertEquals(Long.valueOf(12), session.repsMax());
        assertEquals(Long.valueOf(start + 90_000), session.dueAt());

        payload.put("dueAt", start - 1);
        assertThrows(IllegalArgumentException.class, () -> FitnessWorkoutOverlayPlugin.readSession(payload));
        assertNull(FitnessWorkoutOverlayPlugin.readSession(JSONObject.NULL));
    }

    @Test
    public void usesPlatformSettingsAndTheWindowTypeAllowedOnEachApi() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        Intent permission = FitnessWorkoutOverlayPlugin.permissionIntent(context);
        assertEquals(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, permission.getAction());
        if (Build.VERSION.SDK_INT >= 30) assertNull(permission.getData());
        else assertEquals("package:" + context.getPackageName(), permission.getDataString());

        assertEquals(WindowManager.LayoutParams.TYPE_PHONE, WorkoutOverlayPanel.windowType(24));
        assertEquals(WindowManager.LayoutParams.TYPE_PHONE, WorkoutOverlayPanel.windowType(25));
        assertEquals(WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, WorkoutOverlayPanel.windowType(26));
        assertEquals(WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, WorkoutOverlayPanel.windowType(36));
    }

    @Test
    public void overlayServiceIsPrivateAndStopsWhenTheTaskIsRemoved() throws Exception {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        var component = new ComponentName(context, WorkoutOverlayService.class);
        var service = context.getPackageManager().getServiceInfo(component, 0);
        assertFalse(service.exported);
        assertTrue((service.flags & ServiceInfo.FLAG_STOP_WITH_TASK) != 0);
        if (Build.VERSION.SDK_INT >= 34) {
            assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE, service.getForegroundServiceType());
        }
    }
}
