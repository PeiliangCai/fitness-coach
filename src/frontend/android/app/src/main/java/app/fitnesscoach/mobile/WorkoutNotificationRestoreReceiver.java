package app.fitnesscoach.mobile;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import com.capacitorjs.plugins.localnotifications.LocalNotification;
import com.capacitorjs.plugins.localnotifications.LocalNotificationManager;
import com.capacitorjs.plugins.localnotifications.LocalNotificationSchedule;
import com.capacitorjs.plugins.localnotifications.NotificationStorage;
import com.getcapacitor.CapConfig;
import java.util.ArrayList;
import java.util.Date;
import java.util.List;

public class WorkoutNotificationRestoreReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        if (!Intent.ACTION_BOOT_COMPLETED.equals(intent.getAction())) return;

        NotificationStorage storage = new NotificationStorage(context);
        List<LocalNotification> future = new ArrayList<>();
        Date now = new Date();
        for (String id : storage.getSavedNotificationIds()) {
            LocalNotification notification = storage.getSavedNotification(id);
            if (notification == null) continue;
            LocalNotificationSchedule schedule = notification.getSchedule();
            if (schedule == null) continue;

            Date due = schedule.getAt();
            if (notification.getCancelled() || notification.isTriggered() || (due != null && !due.after(now))) {
                storage.deleteNotification(id);
            } else {
                future.add(notification);
            }
        }

        if (!future.isEmpty()) {
            CapConfig config = CapConfig.loadDefault(context);
            new LocalNotificationManager(storage, null, context, config).schedule(null, future);
        }
    }
}
