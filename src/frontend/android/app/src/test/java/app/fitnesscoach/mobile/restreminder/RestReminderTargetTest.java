package app.fitnesscoach.mobile.restreminder;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import org.json.JSONException;
import org.junit.Test;

public class RestReminderTargetTest {
    private final RestReminderTarget rest = new RestReminderTarget("owner", "workout", "stamp", 10_000, false);

    @Test
    public void onlyFreshForegroundRestCanStartJustAfterItsDeadline() {
        assertTrue(rest.canStart(9_999, false, false));
        assertFalse(rest.canStart(10_001, false, true));
        assertFalse(rest.canStart(10_001, true, false));
        assertTrue(rest.canStart(10_001, true, true));
        assertFalse(rest.canStart(12_001, true, true));
    }

    @Test
    public void deliveryIsBoundedAndIdentityIgnoresAnExactPreferenceChange() {
        assertFalse(rest.canAlert(9_999, true));
        assertTrue(rest.canAlert(10_000, true));
        assertFalse(rest.canAlert(12_001, true));
        assertTrue(rest.canAlert(12_001, false));
        assertFalse(rest.canAlert(20_001, false));
        assertTrue(rest.sameRest(new RestReminderTarget("owner", "workout", "stamp", 10_000, true)));
        assertFalse(rest.sameRest(new RestReminderTarget("other", "workout", "stamp", 10_000, false)));
        assertFalse(rest.sameRest(new RestReminderTarget("owner", "workout", "stamp", 11_000, false)));
    }

    @Test
    public void alarmTicketsPreserveTheActionAndReadOlderRestTickets() throws JSONException {
        RestReminderTarget set = new RestReminderTarget("owner", "workout", "stamp", 10_000, false, "平板支撑");
        assertEquals(set, RestReminderTarget.read(set.toJson()));
        assertEquals(rest, RestReminderTarget.read(rest.toJson()));
        assertFalse(rest.sameRest(set));
    }
}
