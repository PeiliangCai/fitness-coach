package app.fitnesscoach.preview.display.session;

public final class PreviewSession {
    public static final String EXERCISE = "哑铃卧推";
    public static final String SET_DETAILS = "第 2/3 组 · 10 kg × 10 次";
    private static final long REST_MILLIS = 45_000;

    public enum Mode { OVERLAY, NOTIFICATION }

    public enum Phase {
        READY("待开始"), TRAINING("实练中"), REST("组间休息"), REST_FINISHED("休息结束");

        public final String label;

        Phase(String label) {
            this.label = label;
        }
    }

    public final Mode mode;
    private final Phase phase;
    private final long phaseStart;
    private final long previousTrainingMillis;

    private PreviewSession(Mode mode, Phase phase, long now, long previousTrainingMillis) {
        this.mode = mode;
        this.phase = phase;
        phaseStart = now;
        this.previousTrainingMillis = previousTrainingMillis;
    }

    static PreviewSession start(Mode mode, Phase phase, long now, PreviewSession previous) {
        if (previous == null || previous.mode != mode) {
            return new PreviewSession(mode, phase, now, 0);
        }
        if (phase == Phase.TRAINING && previous.phase == Phase.TRAINING) {
            return previous;
        }
        return new PreviewSession(mode, phase, now, previous.trainingMillis(now));
    }

    public Phase phaseAt(long now) {
        return phase == Phase.REST && now >= restDeadline() ? Phase.REST_FINISHED : phase;
    }

    public long trainingMillis(long now) {
        return previousTrainingMillis + (phase == Phase.TRAINING ? now - phaseStart : 0);
    }

    public long restDeadline() {
        return phaseStart + REST_MILLIS;
    }

    public long timerSeconds(long now) {
        if (phase == Phase.TRAINING) {
            return trainingMillis(now) / 1000;
        }
        return (Math.max(0, restDeadline() - now) + 999) / 1000;
    }
}
