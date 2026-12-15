package app.fitnesscoach.mobile.running;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.content.ContextWrapper;
import android.database.DatabaseUtils;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;

import java.io.File;
import java.util.UUID;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public final class RunStoreInstrumentedTest {
    @Test
    public void opensInPrivateDirectoryAndRestoresOnlyThisOwnersPoints() throws Exception {
        Context target = InstrumentationRegistry.getInstrumentation().getTargetContext();
        File root = new File(target.getNoBackupFilesDir(), "test-run-" + UUID.randomUUID());
        assertTrue(root.mkdir());
        Context isolated = new ContextWrapper(target) {
            @Override public File getNoBackupFilesDir() { return root; }
        };
        String owner = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
        String id = UUID.randomUUID().toString();
        RunState.Session initial = new RunState.Session(owner, id, "running", 100, null, 0, 0, 1, false);
        RunState.Session current = initial.withProgress(1000, 2);
        try {
            try (RunStore store = new RunStore(isolated)) {
                assertNull(store.findSession(owner));
                assertEquals(1L, DatabaseUtils.longForQuery(store.getWritableDatabase(), "PRAGMA secure_delete", null));
                store.start(initial, new RunState.Fix(1, 1, 4f, 1000, null));
                store.append(current, new RunState.Fix(1, 1.00003, 4f, 2000, null), 1000);
            }
            try (RunStore store = new RunStore(isolated)) {
                assertEquals(current, store.findSession(owner));
                String other = "1" + owner.substring(1);
                assertNull(store.findSession(other));
                assertEquals(2, store.points(current, 0).length());
                assertEquals(1000, store.points(current, 1).getJSONObject(0).getLong("t"));
                store.saveRoute(owner, id, "[[[1,1],[2,2]]]");
                assertNull(store.loadRoute(other, id));
                store.clear(current);
                assertNull(store.findSession(owner));
                assertEquals(0, store.points(current, 0).length());
                assertEquals("[[[1,1],[2,2]]]", store.loadRoute(owner, id));
                store.deleteRoute(owner, id);
                assertNull(store.loadRoute(owner, id));
            }
        } finally {
            removeTestFiles(root);
        }
    }

    private static void removeTestFiles(File root) {
        File[] children = root.listFiles();
        if (children != null) for (File child : children) removeTestFiles(child);
        root.delete();
    }
}
