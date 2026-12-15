package app.fitnesscoach.mobile.restreminder;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

public final class RestReminderReceiver extends BroadcastReceiver {
    @Override
    public void onReceive(Context context, Intent intent) {
        RestReminderScheduler.get(context).alarmReceived(intent);
    }
}
