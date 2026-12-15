package app.fitnesscoach.mobile.restreminder;

import static org.junit.Assert.assertEquals;

import java.util.List;
import org.junit.Test;

public class CountdownVoiceTest {
    @Test public void nominalCountdownSpeaksThreeSecondsWithoutDelayingDeadline() {
        assertEquals(List.of(new CountdownVoice.Cue(3, 7_000), new CountdownVoice.Cue(2, 8_000),
            new CountdownVoice.Cue(1, 9_000)), CountdownVoice.cues(4_000, 10_000, 6_000));
    }

    @Test public void shortAndResumedCountdownsSkipIneligibleNumbers() {
        assertEquals(List.of(new CountdownVoice.Cue(2, 8_000), new CountdownVoice.Cue(1, 9_000)),
            CountdownVoice.cues(8_000, 10_000, 7_000));
        assertEquals(List.of(new CountdownVoice.Cue(1, 9_000)), CountdownVoice.cues(4_000, 10_000, 8_251));
        assertEquals(List.of(), CountdownVoice.cues(4_000, 10_000, 10_000));
        assertEquals(List.of(), CountdownVoice.cues(0, 10_000, 6_000));
    }
}
