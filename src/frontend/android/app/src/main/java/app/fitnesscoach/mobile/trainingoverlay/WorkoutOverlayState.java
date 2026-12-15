package app.fitnesscoach.mobile.trainingoverlay;

import java.util.Objects;
import java.util.UUID;

final class WorkoutOverlayState {
    private static final long SET_RECOVERY_MS = 2 * 60 * 60_000L;
    private static final long REST_RECOVERY_MS = 10 * 60_000L;
    private static final long OPEN_VALID_MS = 30_000L;
    private static final long SECOND_MS = 1_000L;

    enum Phase { SET, REST }

    enum DisplayPhase { SET, REST, REST_FINISHED }

    record Workout(String workoutId, String ownerScope) {}

    record Session(Workout workout, Phase phase, String exerciseName, long setNumber, Double weightKg,
                   Long reps, Long repsMin, Long repsMax, Long targetSets, long startedAt, Long dueAt) {
        boolean usesSameClock(Session next) {
            return workout.equals(next.workout) && phase == next.phase && startedAt == next.startedAt
                && Objects.equals(dueAt, next.dueAt);
        }
    }

    record Presentation(Session session, DisplayPhase phase, long seconds, long nextUpdateMs) {}

    private record OpenRequest(Workout workout, String token, long expiresAt) {}

    private Session session;
    private long startedElapsed;
    private long dueElapsed;
    private long expiresElapsed;
    private Workout dismissedWorkout;
    private OpenRequest openRequest;
    private OpenRequest pendingOpen;

    // The main thread owns presentation. The Capacitor bridge thread may consume a route.
    synchronized void sync(Session next, long wallNow, long elapsedNow) {
        if (next == null) {
            session = null;
            clearOpen();
            return;
        }
        if (session == null || !session.workout.equals(next.workout)) {
            if (!next.workout.equals(dismissedWorkout)) dismissedWorkout = null;
            clearOpen();
        }
        if (session == null || !session.usesSameClock(next)) {
            if (next.startedAt > wallNow) {
                sync(null, wallNow, elapsedNow);
                return;
            }
            startedElapsed = elapsedNow + (next.startedAt - wallNow);
            if (next.phase == Phase.REST) {
                dueElapsed = elapsedNow + (next.dueAt - wallNow);
                expiresElapsed = dueElapsed + REST_RECOVERY_MS;
            } else {
                expiresElapsed = startedElapsed + SET_RECOVERY_MS;
            }
        }
        session = next;
    }

    synchronized Presentation presentationAt(long now) {
        if (!eligible(now)) return null;
        long untilExpiry = expiresElapsed - now;
        if (session.phase == Phase.SET) {
            long elapsed = Math.max(0, now - startedElapsed);
            long untilTick = SECOND_MS - elapsed % SECOND_MS;
            return new Presentation(session, DisplayPhase.SET, elapsed / SECOND_MS, Math.min(untilTick, untilExpiry));
        }
        long remaining = dueElapsed - now;
        if (remaining <= 0) return new Presentation(session, DisplayPhase.REST_FINISHED, 0, untilExpiry);
        long seconds = 1 + (remaining - 1) / SECOND_MS;
        long untilTick = 1 + (remaining - 1) % SECOND_MS;
        return new Presentation(session, DisplayPhase.REST, seconds, untilTick);
    }

    synchronized long millisUntilExpiry(long now) {
        return Math.max(0, expiresElapsed - now);
    }

    synchronized void dismiss() {
        if (session != null) dismissedWorkout = session.workout;
        clearOpen();
    }

    synchronized void clearDismissal() {
        dismissedWorkout = null;
    }

    synchronized String issueOpen(long now) {
        if (!eligible(now)) return null;
        openRequest = new OpenRequest(session.workout, UUID.randomUUID().toString(), now + OPEN_VALID_MS);
        return openRequest.token;
    }

    synchronized boolean acceptOpen(String token, long now) {
        if (!valid(openRequest, now) || !openRequest.token.equals(token)) return false;
        pendingOpen = openRequest;
        openRequest = null;
        return true;
    }

    synchronized Workout takePendingOpen(long now) {
        Workout result = valid(pendingOpen, now) ? pendingOpen.workout : null;
        pendingOpen = null;
        return result;
    }

    synchronized void clearOpen() {
        openRequest = null;
        pendingOpen = null;
    }

    private boolean eligible(long now) {
        return session != null && !session.workout.equals(dismissedWorkout) && now < expiresElapsed;
    }

    private boolean valid(OpenRequest request, long now) {
        return request != null && eligible(now) && now < request.expiresAt && session.workout.equals(request.workout);
    }
}
