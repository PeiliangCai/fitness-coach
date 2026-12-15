package app.fitnesscoach.mobile.restreminder;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotEquals;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.Manifest;
import android.app.Instrumentation;
import android.app.Notification;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.os.SystemClock;
import android.service.notification.StatusBarNotification;
import android.util.Log;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.lifecycle.Lifecycle;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import app.fitnesscoach.mobile.MainActivity;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;
import org.json.JSONObject;
import org.junit.Assume;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class RestReminderDeliveryTest {
    private final Instrumentation instrumentation = InstrumentationRegistry.getInstrumentation();
    private final Context context = instrumentation.getTargetContext();
    private final NotificationManager notifications = context.getSystemService(NotificationManager.class);

    @Test
    public void previewReadsCurrentDeviceSettingsWithoutStartingTheCountdownService() {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            scenario.onActivity(activity -> {
                RestReminderScheduler scheduler = RestReminderScheduler.get(activity);
                scheduler.sync(null, false);
                var preview = scheduler.previewInApp();
                assertTrue(scheduler.feedback.status(preview.device()).has("volumeMuted"));
                assertEquals(0, scheduler.serviceDueAt());
                assertNull(active(RestReminderService.NOTIFICATION_ID));
                assertNull(active(RestReminderFeedback.NOTIFICATION_ID));
                assertNull(active(RestReminderFeedback.SET_NOTIFICATION_ID));
            });
        }
    }

    @Test
    public void inexactRestPostsOnceAfterLeavingTheAppAndCancellationStopsTheNextOne() {
        allowNotifications();

        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            RestReminderTarget rest = nextRest(6_000);
            scenario.onActivity(activity -> RestReminderScheduler.get(activity).sync(rest, true));
            assertNotNull("The running rest should have a temporary foreground notification", waitFor(RestReminderService.NOTIFICATION_ID, 3_000));
            scenario.onActivity(activity -> {
                RestReminderScheduler scheduler = RestReminderScheduler.get(activity);
                var storage = activity.getSharedPreferences("fitness-rest-reminder", Context.MODE_PRIVATE);
                String activeTimer = storage.getString("pending", null);
                assertNotNull(activeTimer);
                scheduler.previewInApp();
                assertEquals(activeTimer, storage.getString("pending", null));
                assertNull("The preview should not post a result notification", active(RestReminderFeedback.SET_NOTIFICATION_ID));
                assertNull("The preview should not post a rest notification", active(RestReminderFeedback.NOTIFICATION_ID));
            });

            scenario.moveToState(Lifecycle.State.CREATED);
            StatusBarNotification result = waitFor(RestReminderFeedback.NOTIFICATION_ID, 8_000);
            assertNotNull("The timer should alert after the Activity goes into the background", result);
            assertNull("The temporary rest service notification must be removed on delivery", active(RestReminderService.NOTIFICATION_ID));
            scenario.moveToState(Lifecycle.State.RESUMED);
            scenario.onActivity(activity -> RestReminderScheduler.get(activity).sync(rest, false));
            assertEquals(result.getPostTime(), active(RestReminderFeedback.NOTIFICATION_ID).getPostTime());

            scenario.onActivity(activity -> {
                RestReminderScheduler scheduler = RestReminderScheduler.get(activity);
                scheduler.clearAlerts();
                scheduler.sync(nextRest(1_250), true);
                scheduler.sync(null, false);
            });
            scenario.moveToState(Lifecycle.State.CREATED);
            SystemClock.sleep(1_500);
            assertNull(active(RestReminderFeedback.NOTIFICATION_ID));
            assertNull(active(RestReminderService.NOTIFICATION_ID));
        } finally {
            instrumentation.runOnMainSync(() -> {
                RestReminderScheduler.get(context).clearAlerts();
                RestReminderScheduler.get(context).sync(null, false);
            });
        }
    }

    @Test
    public void adjacentDeadlinesReplacePlaybackAndAnOldStopCannotDismissTheNewAlert() throws InterruptedException {
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            isolateNativeClock(scenario);
            RestReminderScheduler scheduler = RestReminderScheduler.get(context);
            var allowed = new AtomicBoolean();
            scenario.onActivity(activity -> {
                scheduler.clearAlerts();
                scheduler.sync(null, false);
                var settings = scheduler.feedback.deviceSettings();
                allowed.set(settings.allowsSound() || settings.allowsVibration());
            });
            Assume.assumeTrue("This test needs audible or vibrating training reminders", allowed.get());

            var firstTicket = new AtomicReference<String>();
            var firstEndsAt = new AtomicReference<Long>();
            scenario.onActivity(activity -> {
                scheduler.sync(nextRest(750), true);
                firstTicket.set(pendingTimer(activity));
            });
            assertNotNull("The first training deadline was armed", firstTicket.get());
            String first = waitForAlert(scheduler, null);
            assertNotNull("The first training deadline started playback", first);

            scenario.onActivity(activity -> {
                JSONObject alert = scheduler.alertState().optJSONObject("alert");
                assertNotNull(alert);
                assertEquals(first, activeToken(scheduler));
                firstEndsAt.set(alert.optLong("endsAt"));
                scheduler.sync(nextRest(750), true);
                String nextTicket = pendingTimer(activity);
                assertNotNull("The second training deadline was armed", nextTicket);
                assertNotEquals(firstTicket.get(), nextTicket);
            });
            String second = waitForAlert(scheduler, first);
            assertNotNull("The second training deadline replaced the ringing alert", second);
            assertNotEquals(first, second);
            assertTrue("The second alert fired before the first would have expired", System.currentTimeMillis() < firstEndsAt.get());

            scenario.onActivity(activity -> {
                new RestReminderReceiver().onReceive(activity,
                    new Intent().setData(Uri.fromParts(RestReminderFeedback.STOP_SCHEME, first, null)));
                assertEquals(second, activeToken(scheduler));
                assertFalse(scheduler.stopAlert(first));
                scheduler.sync(nextRest(20_000), true);
                String followingTimer = pendingTimer(activity);
                assertNotNull(followingTimer);
                assertTrue(scheduler.stopAlert(second));
                assertNull(activeToken(scheduler));
                assertEquals(followingTimer, pendingTimer(activity));
            });
        } finally {
            instrumentation.runOnMainSync(() -> {
                RestReminderScheduler.get(context).clearAlerts();
                RestReminderScheduler.get(context).sync(null, false);
            });
        }
    }

    @Test
    public void backgroundCountdownSpeaksThreeNumbersThenAlertsAndASkippedTimerStaysQuiet() throws Exception {
        allowNotifications();
        RestReminderScheduler scheduler = RestReminderScheduler.get(context);
        String tag = "RestReminder";
        String started = "Countdown voice test " + SystemClock.elapsedRealtime();
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            isolateNativeClock(scenario);
            AtomicBoolean audible = new AtomicBoolean();
            scenario.onActivity(activity -> audible.set(scheduler.feedback.deviceSettings().allowsSound()));
            Assume.assumeTrue("The device uses an audible alarm stream", audible.get());
            scenario.onActivity(activity -> {
                scheduler.clearAlerts();
                scheduler.sync(null, false);
                Log.d(tag, started);
                scheduler.sync(voicedRest(6_000), true);
            });
            assertNotNull(waitFor(RestReminderService.NOTIFICATION_ID, 3_000));
            scenario.moveToState(Lifecycle.State.CREATED);
            assertNotNull(waitFor(RestReminderFeedback.NOTIFICATION_ID, 9_000));
            String logs = reminderLogsAfter(started);
            assertEquals(1, logs.split("Workout countdown voice 3 background=true", -1).length - 1);
            assertEquals(1, logs.split("Workout countdown voice 2 background=true", -1).length - 1);
            assertEquals(1, logs.split("Workout countdown voice 1 background=true", -1).length - 1);
            assertEquals(1, logs.split("Workout rest deadline in background", -1).length - 1);

            scenario.moveToState(Lifecycle.State.RESUMED);
            String skipped = started + " skipped";
            scenario.onActivity(activity -> {
                scheduler.clearAlerts();
                Log.d(tag, skipped);
                scheduler.sync(voicedRest(4_000), true);
                scheduler.sync(null, false, false);
            });
            scenario.moveToState(Lifecycle.State.CREATED);
            SystemClock.sleep(4_250);
            logs = reminderLogsAfter(skipped);
            assertFalse(logs.contains("Workout countdown voice"));
            assertFalse(logs.contains("Workout rest deadline"));
            assertNull(active(RestReminderFeedback.NOTIFICATION_ID));
        } finally {
            instrumentation.runOnMainSync(() -> {
                scheduler.clearAlerts();
                scheduler.sync(null, false);
            });
        }
    }

    private String reminderLogsAfter(String marker) throws IOException {
        try (var input = new android.os.ParcelFileDescriptor.AutoCloseInputStream(
            instrumentation.getUiAutomation().executeShellCommand("logcat -d -v brief -s RestReminder:D"));
             var output = new ByteArrayOutputStream()) {
            input.transferTo(output);
            String logs = output.toString(StandardCharsets.UTF_8.name());
            int position = logs.lastIndexOf(marker);
            assertTrue("Countdown test log starts from this run", position >= 0);
            return logs.substring(position + marker.length());
        }
    }

    private RestReminderTarget voicedRest(long delay) {
        long dueAt = System.currentTimeMillis() + delay;
        return new RestReminderTarget("device-test", "voiced-workout", Long.toString(dueAt), dueAt, false, null, dueAt - 3_000);
    }

    private void isolateNativeClock(ActivityScenario<MainActivity> scenario) throws InterruptedException {
        var blankLoaded = new CountDownLatch(1);
        scenario.onActivity(activity -> {
            // Keep the real Activity resumed while removing the app's other source of timer updates.
            WebView webView = activity.getBridge().getWebView();
            webView.getSettings().setJavaScriptEnabled(false);
            webView.stopLoading();
            webView.setWebViewClient(new WebViewClient() {
                @Override
                public void onPageFinished(WebView view, String url) {
                    if ("about:blank".equals(url)) blankLoaded.countDown();
                }
            });
            webView.loadUrl("about:blank");
        });
        assertTrue("The isolated native reminder screen loaded", blankLoaded.await(5, TimeUnit.SECONDS));
        instrumentation.waitForIdleSync();
    }

    private String pendingTimer(Context context) {
        return context.getSharedPreferences("fitness-rest-reminder", Context.MODE_PRIVATE).getString("pending", null);
    }

    private String waitForAlert(RestReminderScheduler scheduler, String previous) {
        var request = new AtomicReference<String>();
        long until = SystemClock.elapsedRealtime() + 3_000;
        do {
            instrumentation.runOnMainSync(() -> request.set(activeToken(scheduler)));
            String token = request.get();
            if (token != null && !token.equals(previous)) return token;
            SystemClock.sleep(25);
        } while (SystemClock.elapsedRealtime() < until);
        return null;
    }

    private String activeToken(RestReminderScheduler scheduler) {
        JSONObject alert = scheduler.alertState().optJSONObject("alert");
        return alert == null ? null : alert.optString("id");
    }

    @Test
    public void aSecondRestCanAlertWhileTheFirstResultNotificationIsStillDisplayed() {
        allowNotifications();
        int id = RestReminderFeedback.NOTIFICATION_ID;
        RestReminderFeedback feedback = new RestReminderFeedback(context);
        try {
            feedback.clearNotification();
            feedback.postNotification(nextRest(0));
            StatusBarNotification first = waitFor(id, 3_000);
            assertNotNull(first);
            assertEquals(0, first.getNotification().flags & Notification.FLAG_ONLY_ALERT_ONCE);

            feedback.postNotification(nextRest(1));
            StatusBarNotification second = waitFor(id, 3_000, first.getPostTime());
            assertNotNull("The second result should replace the untouched first notification", second);
            assertEquals(0, second.getNotification().flags & Notification.FLAG_ONLY_ALERT_ONCE);
        } finally {
            feedback.clearNotification();
        }
    }

    @Test
    public void repeatedSetCompletionDoesNotPostAgainOrReplaceTheRestResult() {
        allowNotifications();
        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            RestReminderScheduler scheduler = RestReminderScheduler.get(context);
            scenario.onActivity(activity -> scheduler.sync(null, false));
            scenario.moveToState(Lifecycle.State.CREATED);
            long now = System.currentTimeMillis();
            RestReminderTarget set = new RestReminderTarget("instrumentation", "workout", "set|" + now, now, false, "深蹲");
            instrumentation.runOnMainSync(() -> scheduler.completeSet(set));
            StatusBarNotification first = waitFor(RestReminderFeedback.SET_NOTIFICATION_ID, 3_000);
            assertNotNull(first);
            assertEquals("本组完成", first.getNotification().extras.getString(Notification.EXTRA_TITLE));

            SystemClock.sleep(100);
            instrumentation.runOnMainSync(() -> {
                scheduler.completeSet(set);
                scheduler.feedback.postNotification(nextRest(0));
            });
            StatusBarNotification rest = waitFor(RestReminderFeedback.NOTIFICATION_ID, 3_000);
            assertNotNull(rest);
            assertEquals("休息结束", rest.getNotification().extras.getString(Notification.EXTRA_TITLE));
            assertEquals(first.getPostTime(), active(RestReminderFeedback.SET_NOTIFICATION_ID).getPostTime());
        } finally {
            instrumentation.runOnMainSync(() -> RestReminderScheduler.get(context).sync(null, false));
        }
    }

    private void allowNotifications() {
        if (Build.VERSION.SDK_INT >= 33) {
            instrumentation.getUiAutomation().grantRuntimePermission(context.getPackageName(), Manifest.permission.POST_NOTIFICATIONS);
        }
    }

    private RestReminderTarget nextRest(long delayMs) {
        long dueAt = System.currentTimeMillis() + delayMs;
        return new RestReminderTarget("instrumentation", "workout", "workout|" + dueAt, dueAt, false);
    }

    private StatusBarNotification waitFor(int id, long timeoutMs) {
        return waitFor(id, timeoutMs, 0);
    }

    private StatusBarNotification waitFor(int id, long timeoutMs, long after) {
        long until = SystemClock.elapsedRealtime() + timeoutMs;
        do {
            StatusBarNotification active = active(id);
            if (active != null && active.getPostTime() > after) return active;
            SystemClock.sleep(25);
        } while (SystemClock.elapsedRealtime() < until);
        return null;
    }

    private StatusBarNotification active(int id) {
        for (StatusBarNotification current : notifications.getActiveNotifications()) {
            if (current.getId() == id) return current;
        }
        return null;
    }
}
