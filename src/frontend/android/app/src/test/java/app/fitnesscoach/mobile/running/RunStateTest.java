package app.fitnesscoach.mobile.running;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.util.concurrent.TimeUnit;
import org.junit.Test;

public final class RunStateTest {
    private static final String OWNER = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
    private static final String ID = "24e3878b-8fa4-4359-8dbc-74d49fd62b21";

    @Test
    public void startRequiresARecentPreciseFixMeasuredDuringThisSubscription() {
        long now = TimeUnit.SECONDS.toNanos(100);
        long fiveSeconds = TimeUnit.SECONDS.toNanos(5);
        long measured = now - fiveSeconds;
        assertTrue(fix(20, measured).canStart(now, measured));
        assertFalse(fix(20, measured - 1).canStart(now, measured - 1));
        assertFalse(fix(20, measured).canStart(now, measured + 1));
        assertFalse(fix(20.01f, measured).canStart(now, measured));
        assertFalse(fix(10, now + 1).canStart(now, measured));
        assertFalse(fix(Float.NaN, now).canStart(now, measured));
    }

    @Test
    public void elapsedAndPointCountSurviveAResumeIntoTheNextSegment() {
        var interrupted = new RunState.Session(OWNER, ID, "paused", 1_760_000_000_000L, null, 15_321, 2, 15, true);
        var resumed = interrupted.resumed();
        assertEquals("running", resumed.state());
        assertEquals(interrupted.startedAt(), resumed.startedAt());
        assertEquals(15_321L, resumed.elapsed());
        assertEquals(15, resumed.count());
        assertEquals(3, resumed.segment());
        assertFalse(resumed.interrupted());
        assertNull(resumed.endedAt());
        assertEquals(1_234, RunState.millisBetween(2_000_000_000L, 3_234_000_001L));
        assertEquals(0, RunState.millisBetween(3_234_000_001L, 2_000_000_000L));
    }

    @Test
    public void pageOffsetsResetIfTheSessionChangesOrTheCursorIsInvalid() {
        assertEquals(0, RunState.snapshotOffset(ID, null, 1, 12));
        assertEquals(0, RunState.snapshotOffset(ID, "other", 1, 12));
        assertEquals(0, RunState.snapshotOffset(ID, ID, -1, 12));
        assertEquals(0, RunState.snapshotOffset(ID, ID, 13, 12));
        assertEquals(7, RunState.snapshotOffset(ID, ID, 7, 12));
        assertEquals(12, RunState.snapshotOffset(ID, ID, 12, 12));
    }

    @Test
    public void ownerAndIdCanOnlyNameSafeLocalStorageEntries() {
        assertTrue(RunState.validOwner(OWNER));
        assertTrue(RunState.validId(ID));
        assertFalse(RunState.validOwner("../run"));
        assertFalse(RunState.validOwner(OWNER.toUpperCase(java.util.Locale.ROOT)));
        assertFalse(RunState.validId("../" + ID));
    }

    private static RunState.Fix fix(float accuracy, long measuredNanos) {
        return new RunState.Fix(30, 110, accuracy, measuredNanos, null);
    }
}
