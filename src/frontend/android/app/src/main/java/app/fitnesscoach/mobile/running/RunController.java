package app.fitnesscoach.mobile.running;

import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.location.Location;
import android.location.LocationListener;
import android.location.LocationManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.SystemClock;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.io.IOException;
import java.util.function.BooleanSupplier;
import org.json.JSONArray;

/** Owns the GPS listener and serializes session changes, snapshots, and durable writes off the UI thread. */
final class RunController {
    private static final String GPS = LocationManager.GPS_PROVIDER;
    private static final int CHECKPOINT_MS = 2_000;
    private static final int FOREGROUND_START_LIMIT_MS = 5_000;
    private static RunController instance;

    private final Context context;
    private final Handler worker;
    private final LocationManager location;
    private final RunStore store;
    private final Runnable checkRecording = this::checkRecording;
    private Live live;
    private StartRequest pending;
    private Foreground foreground;
    private long nextToken;

    static synchronized RunController get(Context context) {
        if (instance == null) instance = new RunController(context.getApplicationContext());
        return instance;
    }

    private RunController(Context context) {
        this.context = context;
        location = context.getSystemService(LocationManager.class);
        store = new RunStore(context);
        HandlerThread thread = new HandlerThread("FitnessRun");
        thread.start();
        worker = new Handler(thread.getLooper());
    }

    void command(PluginCall call, String owner, String id, String action, Object activity, BooleanSupplier visible) {
        respond(call, () -> {
            RunState.Session session = session(owner);
            if ((session != null && !id.equals(session.id()))
                || (live != null && owner.equals(live.owner) && !id.equals(live.id))) throw busy();
            switch (action) {
                case "prepare" -> prepare(owner, id, activity, visible, session);
                case "start", "resume" -> {
                    if (start(call, owner, id, activity, visible, session, action.equals("resume"))) return null;
                }
                case "pause" -> pause(owner, session);
                case "finish" -> finish(owner, session);
                case "clear" -> clear(owner, session);
                default -> throw failed();
            }
            call.resolve();
            return null;
        });
    }

    void snapshot(PluginCall call, String owner, String id, int offset) {
        respond(call, () -> {
            RunState.Session session = session(owner);
            if (session == null) {
                JSObject result = new JSObject().put("points", new JSONArray()).put("offset", 0).put("total", 0);
                if (isLive(owner)) {
                    JSObject summary = new JSObject().put("id", live.id).put("state", "locating").put("elapsedMs", 0);
                    putSignal(summary, live.fix);
                    result.put("session", summary);
                }
                return result;
            }
            int start = RunState.snapshotOffset(session.id(), id, offset, session.count());
            long elapsed = isLive(owner) ? live.elapsed(SystemClock.elapsedRealtimeNanos()) : session.elapsed();
            JSObject summary = new JSObject().put("id", session.id()).put("state", session.state())
                .put("startedAt", session.startedAt()).put("elapsedMs", elapsed);
            if (session.endedAt() != null) summary.put("endedAt", session.endedAt());
            if (session.interrupted()) summary.put("interrupted", true);
            if (isLive(owner)) putSignal(summary, live.fix);
            return new JSObject().put("session", summary).put("points", store.points(session, start))
                .put("offset", start).put("total", session.count());
        });
    }

    void saveRoute(PluginCall call, String owner, String id, String data) {
        respond(call, () -> {
            RunState.Session session = session(owner);
            if (session == null || !id.equals(session.id()) || !"finished".equals(session.state())) throw failed();
            store.saveRoute(owner, id, data);
            return new JSObject();
        });
    }

    void loadRoute(PluginCall call, String owner, String id) {
        respond(call, () -> {
            String data = store.loadRoute(owner, id);
            return data == null ? new JSObject() : new JSObject().put("data", data);
        });
    }

    void deleteRoute(PluginCall call, String owner, String id) {
        respond(call, () -> {
            store.deleteRoute(owner, id);
            return new JSObject();
        });
    }

    void leftForeground(Object activity) {
        worker.post(() -> {
            if (live != null && live.activity == activity && live.session == null && pending == null) stopTracking();
        });
    }

    void serviceReady(RunService service, int startId, long token) {
        worker.post(() -> {
            if (pending == null || pending.token() != token) {
                service.stop(startId);
                return;
            }
            StartRequest request = pending;
            pending = null;
            foreground = new Foreground(service, startId);
            try {
                requireGps();
                if (request.resume() == null) recordStart(request);
                else recordResume(request);
                worker.postDelayed(checkRecording, 1_000);
                request.call().resolve();
            } catch (Failure failure) {
                discardFailedStart(request);
                reject(request.call(), failure);
            } catch (RuntimeException failure) {
                discardFailedStart(request);
                reject(request.call(), failed());
            }
        });
    }

    void serviceFailed(long token) {
        worker.post(() -> failPending(token, new Failure("unavailable", "暂时无法开启后台跑步记录，请回到此页面重试。")));
    }

    void serviceDestroyed(RunService service) {
        worker.post(() -> {
            if (foreground == null || foreground.service() != service) return;
            foreground = null;
            interruptRecording();
        });
    }

    private void prepare(String owner, String id, Object activity, BooleanSupplier visible, RunState.Session session) {
        requireVisible(visible);
        if (pending != null || session != null || (live != null && (!isLive(owner) || live.activity != activity))) throw busy();
        requireGps();
        if (live != null) return;
        Live locating = new Live(owner, id, activity, 0);
        subscribe(locating);
        live = locating;
    }

    /** Returns false when completion belongs to the foreground-service callback. */
    private boolean start(PluginCall call, String owner, String id, Object activity, BooleanSupplier visible,
                          RunState.Session session, boolean resume) {
        requireVisible(visible);
        if (pending != null || (live != null && !isLive(owner))) throw busy();
        if (session != null && "running".equals(session.state())) return true;
        requireGps();
        if (resume) {
            if (session == null || !"paused".equals(session.state())) throw failed();
        } else {
            if (session != null) throw busy();
            if (live == null || live.activity != activity) throw new Failure("weak", "请重新定位，等待 GPS 信号稳定后开始。");
            requireStartFix(live, SystemClock.elapsedRealtimeNanos());
        }
        long token = ++nextToken;
        pending = new StartRequest(token, call, owner, id, activity, visible, resume ? session : null);
        try {
            ContextCompat.startForegroundService(context, new Intent(context, RunService.class).putExtra(RunService.TOKEN, token));
        } catch (IllegalStateException | SecurityException unavailable) {
            pending = null;
            if (!visible.getAsBoolean()) stopTracking();
            throw new Failure("unavailable", "暂时无法开启后台跑步记录，请回到此页面重试。");
        }
        worker.postDelayed(() -> failPending(token, new Failure("unavailable", "开启后台跑步记录超时，请重试。")),
            FOREGROUND_START_LIMIT_MS);
        return false;
    }

    private void recordStart(StartRequest request) {
        long now = SystemClock.elapsedRealtimeNanos();
        requireStartFix(live, now);
        RunState.Session session = new RunState.Session(request.owner(), request.id(), "running", System.currentTimeMillis(),
            null, 0, 0, 1, false);
        store.start(session, live.fix);
        live.session = session;
        live.activeSinceNanos = now;
        live.checkpointNanos = now;
    }

    private void recordResume(StartRequest request) {
        RunState.Session session = request.resume().resumed();
        long now = SystemClock.elapsedRealtimeNanos();
        Live resumed = new Live(request.owner(), request.id(), request.activity(), session.elapsed());
        resumed.activeSinceNanos = now;
        resumed.checkpointNanos = now;
        subscribe(resumed);
        live = resumed;
        store.update(session);
        resumed.session = session;
    }

    private void pause(String owner, RunState.Session session) {
        if (pending != null && owner.equals(pending.owner())) failPending(pending.token(), failed());
        if (session != null && "running".equals(session.state())) {
            stopRecording("paused", false);
        } else if (isLive(owner)) {
            stopTracking();
        }
    }

    private void finish(String owner, RunState.Session session) {
        if (session == null) throw failed();
        if (pending != null && owner.equals(pending.owner())) failPending(pending.token(), failed());
        if ("running".equals(session.state())) stopRecording("finished", false);
        if ("paused".equals(session.state())) {
            store.update(session.ended("finished", System.currentTimeMillis(), session.elapsed(), session.interrupted()));
        }
    }

    private void clear(String owner, RunState.Session session) {
        if (session != null && !"finished".equals(session.state())) throw busy();
        if (pending != null && owner.equals(pending.owner())) failPending(pending.token(), failed());
        if (isLive(owner)) stopTracking();
        if (session != null) store.clear(session);
    }

    private RunState.Session session(String owner) {
        if (isLive(owner) && live.session != null) return live.session;
        RunState.Session session = store.findSession(owner);
        if (session != null && "running".equals(session.state())) {
            session = session.ended("paused", null, session.elapsed(), true);
            store.update(session);
        }
        return session;
    }

    private boolean isLive(String owner) {
        return live != null && owner.equals(live.owner);
    }

    private void subscribe(Live subscription) {
        try {
            location.requestLocationUpdates(GPS, 1_000, 0, subscription, worker.getLooper());
        } catch (SecurityException denied) {
            throw permissionFailure(context);
        } catch (IllegalArgumentException | IllegalStateException unavailable) {
            throw new Failure("unavailable", "此设备暂时无法提供 GPS 定位。");
        }
    }

    private void receiveFix(Live subscription, Location point) {
        if (subscription != live || !GPS.equals(point.getProvider()) || !point.hasAccuracy()) return;
        long now = SystemClock.elapsedRealtimeNanos();
        Float speed = null;
        if (Build.VERSION.SDK_INT >= 26 && point.hasSpeed() && point.hasSpeedAccuracy()
            && Float.isFinite(point.getSpeed()) && point.getSpeed() >= 0
            && point.getSpeedAccuracyMetersPerSecond() >= 0 && point.getSpeedAccuracyMetersPerSecond() <= 1.5f) {
            speed = point.getSpeed();
        }
        RunState.Fix fix = new RunState.Fix(point.getLatitude(), point.getLongitude(), point.getAccuracy(),
            point.getElapsedRealtimeNanos(), speed);
        if (!fix.fresh(now, subscription.locationSinceNanos) || (subscription.fix != null
            && fix.measuredNanos() <= subscription.fix.measuredNanos())) return;
        subscription.fix = fix;
        if (subscription.session == null || fix.accuracy() > 50 || fix.measuredNanos() < subscription.activeSinceNanos) return;
        try {
            RunState.Session progress = subscription.session.withProgress(subscription.elapsed(now), subscription.session.count() + 1);
            store.append(progress, fix, subscription.elapsed(fix.measuredNanos()));
            subscription.session = progress;
            subscription.checkpointNanos = now;
        } catch (RuntimeException storageFailure) {
            interruptRecording();
        }
    }

    private void checkRecording() {
        if (live == null || live.session == null) return;
        try {
            requireGps();
            long now = SystemClock.elapsedRealtimeNanos();
            if (RunState.millisBetween(live.checkpointNanos, now) >= CHECKPOINT_MS) {
                RunState.Session progress = live.session.withProgress(live.elapsed(now), live.session.count());
                store.update(progress);
                live.session = progress;
                live.checkpointNanos = now;
            }
            worker.postDelayed(checkRecording, 1_000);
        } catch (RuntimeException failure) {
            interruptRecording();
        }
    }

    private void stopRecording(String state, boolean interrupted) {
        RunState.Session ended = live.session.ended(state, "finished".equals(state) ? System.currentTimeMillis() : null,
            live.elapsed(SystemClock.elapsedRealtimeNanos()), interrupted);
        stopTracking();
        stopService();
        store.update(ended);
    }

    private void interruptRecording() {
        if (live == null || live.session == null) return;
        try {
            stopRecording("paused", true);
        } catch (RuntimeException storageFailure) {
            // A later snapshot can recover the last committed checkpoint as an interrupted run.
        }
    }

    private void stopTracking() {
        Live subscription = live;
        live = null;
        worker.removeCallbacks(checkRecording);
        if (subscription != null) {
            try {
                location.removeUpdates(subscription);
            } catch (RuntimeException unavailable) {
                // Deliveries already queued for this listener are ignored.
            }
        }
    }

    private void stopService() {
        Foreground current = foreground;
        foreground = null;
        if (current != null) current.service().stop(current.startId());
    }

    private void failPending(long token, Failure failure) {
        if (pending == null || pending.token() != token) return;
        StartRequest request = pending;
        pending = null;
        discardFailedStart(request);
        reject(request.call(), failure);
    }

    private void discardFailedStart(StartRequest request) {
        stopService();
        if (request.resume() != null || !request.visible().getAsBoolean()) stopTracking();
    }

    private void requireGps() {
        if (!finePermission(context)) throw permissionFailure(context);
        if (location == null || !location.getAllProviders().contains(GPS)) {
            throw new Failure("unavailable", "此设备暂时无法提供 GPS 定位。");
        }
        if (!location.isProviderEnabled(GPS)) throw new Failure("disabled", "请在系统设置中打开定位服务。");
    }

    private static void requireVisible(BooleanSupplier visible) {
        if (!visible.getAsBoolean()) throw new Failure("unavailable", "请回到跑步页面再试一次。");
    }

    private static void requireStartFix(Live live, long now) {
        if (live == null || live.fix == null || !live.fix.canStart(now, live.locationSinceNanos)) {
            throw new Failure("weak", "GPS 信号较弱，请到开阔处等待定位稳定。");
        }
    }

    private static void putSignal(JSObject summary, RunState.Fix fix) {
        if (fix != null) summary.put("accuracy", fix.accuracy())
            .put("fixAgeMs", RunState.millisBetween(fix.measuredNanos(), SystemClock.elapsedRealtimeNanos()));
    }

    private void respond(PluginCall call, Operation operation) {
        worker.post(() -> {
            try {
                JSObject result = operation.run();
                if (result != null) call.resolve(result);
            } catch (Failure failure) {
                reject(call, failure);
            } catch (IOException | RuntimeException failure) {
                reject(call, failed());
            }
        });
    }

    static boolean finePermission(Context context) {
        return ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_FINE_LOCATION) == PackageManager.PERMISSION_GRANTED;
    }

    static Failure permissionFailure(Context context) {
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED) {
            return new Failure("approximate", "请允许使用精确位置后重试。");
        }
        return new Failure("denied", "请允许应用在使用时访问位置。");
    }

    static Failure failed() {
        return new Failure("failed", "无法完成跑步记录操作，请重试。");
    }

    static Failure busy() {
        return new Failure("busy", "已有一项跑步记录正在处理。");
    }

    static void reject(PluginCall call, Failure failure) {
        call.reject(failure.getMessage(), failure.code);
    }

    static final class Failure extends RuntimeException {
        private final String code;

        Failure(String code, String message) {
            super(message);
            this.code = code;
        }
    }

    private interface Operation {
        JSObject run() throws IOException;
    }

    private record StartRequest(long token, PluginCall call, String owner, String id, Object activity,
                                BooleanSupplier visible, RunState.Session resume) {}

    private record Foreground(RunService service, int startId) {}

    private final class Live implements LocationListener {
        final String owner;
        final String id;
        final Object activity;
        final long baseElapsed;
        final long locationSinceNanos = SystemClock.elapsedRealtimeNanos();
        RunState.Session session;
        RunState.Fix fix;
        long activeSinceNanos;
        long checkpointNanos;

        Live(String owner, String id, Object activity, long baseElapsed) {
            this.owner = owner;
            this.id = id;
            this.activity = activity;
            this.baseElapsed = baseElapsed;
        }

        long elapsed(long nowNanos) {
            return baseElapsed + RunState.millisBetween(activeSinceNanos, nowNanos);
        }

        @Override
        public void onLocationChanged(Location point) {
            receiveFix(this, point);
        }

        @Override
        public void onProviderEnabled(String provider) {}

        @Override
        public void onProviderDisabled(String provider) {
            if (this != live || !GPS.equals(provider)) return;
            if (session != null) interruptRecording();
            else fix = null;
        }

        @Override
        @SuppressWarnings("deprecation")
        public void onStatusChanged(String provider, int status, Bundle extras) {}
    }
}
