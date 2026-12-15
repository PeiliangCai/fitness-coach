package app.fitnesscoach.mobile.trainingoverlay;

import org.junit.Test;

import static app.fitnesscoach.mobile.trainingoverlay.WorkoutOverlayState.DisplayPhase.REST;
import static app.fitnesscoach.mobile.trainingoverlay.WorkoutOverlayState.DisplayPhase.REST_FINISHED;
import static app.fitnesscoach.mobile.trainingoverlay.WorkoutOverlayState.DisplayPhase.SET;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public class WorkoutOverlayStateTest {
    private static final long EPOCH = 1_800_000_000_000L;
    private static final long ELAPSED = 42_000;
    private static final WorkoutOverlayState.Workout FIRST = new WorkoutOverlayState.Workout("session", "account-a");
    private static final WorkoutOverlayState.Workout OTHER = new WorkoutOverlayState.Workout("session", "account-b");
    private final WorkoutOverlayState state = new WorkoutOverlayState();

    @Test
    public void measuresSetFromActualStartAndPreservesAnchorAcrossEditsAndWallClockChanges() {
        state.sync(set(FIRST, EPOCH - 2_100, "深蹲"), EPOCH, ELAPSED);
        var initial = state.presentationAt(ELAPSED);
        assertEquals(SET, initial.phase());
        assertEquals(2, initial.seconds());
        assertEquals(900, initial.nextUpdateMs());

        state.sync(set(FIRST, EPOCH - 2_100, "杠铃深蹲"), EPOCH - 50_000, ELAPSED + 1_000);
        var edited = state.presentationAt(ELAPSED + 1_000);
        assertEquals("杠铃深蹲", edited.session().exerciseName());
        assertEquals(3, edited.seconds());
        assertNull(state.presentationAt(ELAPSED - 2_100 + 2 * 60 * 60_000));
    }

    @Test
    public void restRoundsUpAndWaitsAfterDueUntilRecoveryWindowCloses() {
        state.sync(rest(FIRST, EPOCH - 4_500, EPOCH + 1_500), EPOCH, ELAPSED);
        var initial = state.presentationAt(ELAPSED);
        assertEquals(REST, initial.phase());
        assertEquals(2, initial.seconds());
        assertEquals(500, initial.nextUpdateMs());
        assertEquals(1, state.presentationAt(ELAPSED + 1_499).seconds());

        var ready = state.presentationAt(ELAPSED + 1_500);
        assertEquals(REST_FINISHED, ready.phase());
        assertEquals(0, ready.seconds());
        assertEquals(10 * 60_000, ready.nextUpdateMs());
        assertNotNull(state.presentationAt(ELAPSED + 1_500 + 10 * 60_000 - 1));
        assertNull(state.presentationAt(ELAPSED + 1_500 + 10 * 60_000));
    }

    @Test
    public void staleAndFutureSnapshotsCannotProduceAWindowOrRoute() {
        state.sync(rest(FIRST, EPOCH - 3 * 24 * 60 * 60_000L, EPOCH - 3 * 24 * 60 * 60_000L + 90_000), EPOCH, ELAPSED);
        assertNull(state.presentationAt(ELAPSED));
        assertNull(state.issueOpen(ELAPSED));
        state.sync(set(FIRST, EPOCH + 1, "深蹲"), EPOCH, ELAPSED);
        assertNull(state.presentationAt(ELAPSED));
    }

    @Test
    public void dismissKeepsTheSameWorkoutHiddenAcrossStagesAndAllowsTheNextWorkout() {
        state.sync(set(FIRST, EPOCH, "深蹲"), EPOCH, ELAPSED);
        state.dismiss();
        state.sync(null, EPOCH + 500, ELAPSED + 500);
        state.sync(rest(FIRST, EPOCH + 1_000, EPOCH + 4_000), EPOCH + 1_000, ELAPSED + 1_000);
        assertNull(state.presentationAt(ELAPSED + 1_000));
        assertNull(state.issueOpen(ELAPSED + 1_000));

        var next = new WorkoutOverlayState.Workout("next-session", FIRST.ownerScope());
        state.sync(set(next, EPOCH + 2_000, "深蹲"), EPOCH + 2_000, ELAPSED + 2_000);
        assertEquals(next, state.presentationAt(ELAPSED + 2_000).session().workout());
    }

    @Test
    public void onlyTheLatestRealClickCanBeAcceptedAndDeliveredOnce() {
        state.sync(set(FIRST, EPOCH, "深蹲"), EPOCH, ELAPSED);
        String older = state.issueOpen(ELAPSED);
        String newer = state.issueOpen(ELAPSED + 1);
        assertFalse(state.acceptOpen("external-intent", ELAPSED + 2));
        assertFalse(state.acceptOpen(older, ELAPSED + 2));
        assertTrue(state.acceptOpen(newer, ELAPSED + 2));
        assertFalse(state.acceptOpen(newer, ELAPSED + 3));
        assertEquals(FIRST, state.takePendingOpen(ELAPSED + 4));
        assertNull(state.takePendingOpen(ELAPSED + 5));
    }

    @Test
    public void explicitEnableAllowsTheDismissedWorkoutAgain() {
        state.sync(set(FIRST, EPOCH, "深蹲"), EPOCH, ELAPSED);
        state.dismiss();
        state.sync(null, EPOCH + 500, ELAPSED + 500);
        state.clearDismissal();
        state.sync(set(FIRST, EPOCH, "深蹲"), EPOCH + 1_000, ELAPSED + 1_000);
        assertEquals(FIRST, state.presentationAt(ELAPSED + 1_000).session().workout());
    }

    @Test
    public void routesExpireBeforeAndAfterTheActivityReceivesTheIntent() {
        state.sync(set(FIRST, EPOCH, "深蹲"), EPOCH, ELAPSED);
        String expired = state.issueOpen(ELAPSED);
        long later = ELAPSED + 30_000;
        assertFalse(state.acceptOpen(expired, later));
        String token = state.issueOpen(later);
        assertTrue(state.acceptOpen(token, later + 1));
        assertNull(state.takePendingOpen(later + 30_000));
    }

    @Test
    public void logoutAndScopeChangesWinOverInFlightIntentAndPendingRoute() {
        state.sync(set(FIRST, EPOCH, "深蹲"), EPOCH, ELAPSED);
        String token = state.issueOpen(ELAPSED);
        state.sync(null, EPOCH, ELAPSED);
        assertFalse(state.acceptOpen(token, ELAPSED));
        assertNull(state.presentationAt(ELAPSED));

        state.sync(set(FIRST, EPOCH, "深蹲"), EPOCH, ELAPSED);
        String accepted = state.issueOpen(ELAPSED);
        assertTrue(state.acceptOpen(accepted, ELAPSED + 1));
        state.sync(set(OTHER, EPOCH, "弓步"), EPOCH + 1, ELAPSED + 1);
        assertNull(state.takePendingOpen(ELAPSED + 2));
        assertEquals(OTHER, state.presentationAt(ELAPSED + 2).session().workout());
    }

    private static WorkoutOverlayState.Session set(WorkoutOverlayState.Workout workout, long at, String exercise) {
        return new WorkoutOverlayState.Session(workout, WorkoutOverlayState.Phase.SET, exercise, 1,
            30.5, 7L, null, null, 4L, at, null);
    }

    private static WorkoutOverlayState.Session rest(WorkoutOverlayState.Workout workout, long at, long due) {
        return new WorkoutOverlayState.Session(workout, WorkoutOverlayState.Phase.REST, "深蹲", 2,
            null, null, 8L, 12L, 4L, at, due);
    }
}
