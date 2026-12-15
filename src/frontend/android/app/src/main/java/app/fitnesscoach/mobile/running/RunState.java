package app.fitnesscoach.mobile.running;

import java.util.concurrent.TimeUnit;
import java.util.regex.Pattern;

final class RunState {
    private static final Pattern OWNER = Pattern.compile("[0-9a-f]{64}");
    private static final Pattern ID = Pattern.compile("[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}");
    private static final long MAX_FIX_AGE_NANOS = TimeUnit.SECONDS.toNanos(5);

    static boolean validOwner(String owner) {
        return owner != null && OWNER.matcher(owner).matches();
    }

    static boolean validId(String id) {
        return id != null && ID.matcher(id).matches();
    }

    static long millisBetween(long fromNanos, long toNanos) {
        return TimeUnit.NANOSECONDS.toMillis(Math.max(0, toNanos - fromNanos));
    }

    static int snapshotOffset(String id, String knownId, int offset, int count) {
        return id.equals(knownId) && offset >= 0 && offset <= count ? offset : 0;
    }

    record Fix(double lat, double lon, float accuracy, long measuredNanos, Float speed) {
        boolean fresh(long nowNanos, long subscriptionNanos) {
            return Double.isFinite(lat) && Math.abs(lat) <= 90 && Double.isFinite(lon) && Math.abs(lon) <= 180
                && Float.isFinite(accuracy) && accuracy > 0 && measuredNanos >= subscriptionNanos
                && measuredNanos <= nowNanos && nowNanos - measuredNanos <= MAX_FIX_AGE_NANOS;
        }

        boolean canStart(long nowNanos, long subscriptionNanos) {
            return accuracy <= 20 && fresh(nowNanos, subscriptionNanos);
        }
    }

    record Session(String owner, String id, String state, long startedAt, Long endedAt, long elapsed,
                   int segment, int count, boolean interrupted) {
        Session withProgress(long elapsed, int count) {
            return new Session(owner, id, state, startedAt, endedAt, elapsed, segment, count, interrupted);
        }

        Session ended(String state, Long endedAt, long elapsed, boolean interrupted) {
            return new Session(owner, id, state, startedAt, endedAt, elapsed, segment, count, interrupted);
        }

        Session resumed() {
            return new Session(owner, id, "running", startedAt, null, elapsed, segment + 1, count, false);
        }
    }
}
