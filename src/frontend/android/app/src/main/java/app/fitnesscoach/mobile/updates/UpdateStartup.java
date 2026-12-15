package app.fitnesscoach.mobile.updates;

import java.io.File;
import java.io.IOException;
import java.util.UUID;

final class UpdateStartup {
    record Navigation(File site, String trialToken) {}

    enum Block {
        TRAINING("training"), BUSY("busy"), CHANGED("changed");

        final String value;

        Block(String value) {
            this.value = value;
        }
    }

    record Readiness(boolean restarting, Navigation navigation, Block blocked) {
        static final Readiness READY = new Readiness(false, null, null);
        static final Readiness WAITING = new Readiness(true, null, null);

        static Readiness restarting(Navigation navigation) {
            return new Readiness(true, navigation, null);
        }

        static Readiness blocked(Block reason) {
            return new Readiness(false, null, reason);
        }
    }

    private record Trial(UpdateStore.Site site, String token) {}

    private final UpdateStore store;
    private Object activity;
    private boolean pageReady;
    private Trial trial;
    private String confirmedTrialToken;

    UpdateStartup(UpdateStore store) {
        this.store = store;
    }

    synchronized File openActivity(Object owner) {
        if (trial != null) expire(activity, trial.token());
        activity = owner;
        pageReady = false;
        confirmedTrialToken = null;
        return directory(store.active());
    }

    synchronized Readiness ready(Object owner, String trialToken) {
        if (owner != activity) return Readiness.WAITING;
        if (trial != null) {
            if (!trial.token().equals(trialToken)) return Readiness.WAITING;
            try {
                store.confirmTrial();
            } catch (IOException e) {
                return Readiness.restarting(expire(owner, trialToken));
            }
            confirmedTrialToken = trialToken;
            trial = null;
        } else if (trialToken != null && !trialToken.equals(confirmedTrialToken)) {
            return Readiness.WAITING;
        }
        pageReady = true;
        return Readiness.READY;
    }

    synchronized Readiness apply(Object owner, int expectedVersion, boolean trainingActive, boolean safe) throws IOException {
        if (owner != activity) return Readiness.blocked(Block.BUSY);
        if (trial != null) return Readiness.WAITING;
        if (trainingActive) return Readiness.blocked(Block.TRAINING);
        if (!pageReady || !safe) return Readiness.blocked(Block.BUSY);

        UpdateStore.Site candidate = store.staged();
        if (candidate == null || candidate.version() != expectedVersion || !store.beginTrial(candidate)) {
            return Readiness.blocked(Block.CHANGED);
        }

        pageReady = false;
        trial = new Trial(candidate, UUID.randomUUID().toString());
        return Readiness.restarting(new Navigation(directory(candidate), trial.token()));
    }

    synchronized Navigation expire(Object owner, String token) {
        if (owner != activity || trial == null || !trial.token().equals(token)) return null;
        trial = null;
        store.rejectTrial();
        return new Navigation(directory(store.active()), null);
    }

    synchronized int webVersion() {
        return store.versionOf(trial == null ? store.active() : trial.site());
    }

    synchronized boolean pageCanInstall(Object owner) {
        return activity == owner && pageReady && trial == null;
    }

    private static File directory(UpdateStore.Site site) {
        return site == null ? null : site.directory();
    }
}
