package app.fitnesscoach.mobile.restreminder;

import android.os.Handler;
import java.util.ArrayList;
import java.util.List;
import java.util.Objects;

final class CountdownVoice {
    static final long GRACE_MS = 250;

    interface Output {
        void speak(int seconds, Object voice);
        void stop(Object voice);
    }

    record Cue(int seconds, long at) {}

    private final Handler handler;
    private final Output output;
    private final List<Runnable> scheduled = new ArrayList<>();
    private String ticket;
    private long lastClearedDeadline;

    CountdownVoice(Handler handler, Output output) {
        this.handler = handler;
        this.output = output;
    }

    static List<Cue> cues(long startsAt, long endsAt, long now) {
        List<Cue> cues = new ArrayList<>(3);
        if (startsAt <= 0 || endsAt <= now) return cues;
        for (int seconds = 3; seconds >= 1; --seconds) {
            long at = endsAt - seconds * 1_000L;
            if (at >= startsAt && now - at <= GRACE_MS) cues.add(new Cue(seconds, at));
        }
        return cues;
    }

    void arm(String key, long begins, long deadline) {
        if (Objects.equals(ticket, key)) return;
        clear();
        ticket = key;
        long now = System.currentTimeMillis();
        for (Cue cue : cues(begins, deadline, now)) {
            // Reopening or rescheduling the same timer must not replay a cue already spoken.
            if (cue.at() <= lastClearedDeadline) continue;
            Runnable action = () -> {
                long at = System.currentTimeMillis();
                if (!key.equals(ticket) || at < cue.at() || at - cue.at() > GRACE_MS) return;
                lastClearedDeadline = cue.at();
                output.speak(cue.seconds(), this);
            };
            scheduled.add(action);
            handler.postDelayed(action, Math.max(0, cue.at() - now));
        }
    }

    void clear() {
        ticket = null;
        for (Runnable action : scheduled) handler.removeCallbacks(action);
        scheduled.clear();
        output.stop(this);
    }
}
