package app.fitnesscoach.mobile.updates;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.Consumer;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class ApkUpdateCacheTest {
    private static final byte[] APK = new byte[256 * 1024];
    static {
        for (int i = 0; i < APK.length; i++) APK[i] = (byte) (i % 251);
    }
    private static final UpdateManifest.Apk TARGET = new UpdateManifest.Apk(15, "2.0",
        UpdateArchive.hex(UpdateArchive.sha256().digest(APK)), APK.length);
    private static final int OVERLAP = UpdateDownload.APK_RESUME_OVERLAP_BYTES;

    @Rule public TemporaryFolder temporary = new TemporaryFolder();

    @Test
    public void interruptedWorkerAndNewCacheInstanceRetainProgressThenReuseCompletedApkWithoutNetwork() throws Exception {
        File files = temporary.newFolder("files");
        File old = temporary.newFolder("cache");
        ApkUpdateCache first = new ApkUpdateCache(files, old);
        int saved = 67_123;
        List<String> attempts = new ArrayList<>();
        assertThrows(IOException.class, () -> first.prepare(TARGET, () -> false, ignored -> {}, partial -> {
            download(partial, (range, timeout) -> {
                attempts.add(range);
                if (attempts.size() > 1) throw new IOException("Lost network");
                return partial(0, APK.length, new ByteArrayInputStream(APK, 0, saved));
            }, null, false, new AtomicLong(), ignored -> {});
        }, ignored -> { throw new AssertionError("The partial file cannot reach package verification"); }));
        assertEquals(List.of(range(0, APK.length), range(saved - OVERLAP, APK.length), range(saved - OVERLAP, APK.length)), attempts);
        assertEquals(saved, first.retained(TARGET));
        assertFalse(first.ready(TARGET));

        ApkUpdateCache resumed = new ApkUpdateCache(files, old);
        resumed.prune(TARGET, true, null);
        assertEquals(saved, resumed.retained(TARGET));
        List<UpdateDownload.Progress> updates = new ArrayList<>();
        AtomicInteger verified = new AtomicInteger();
        File ready = resumed.prepare(TARGET, () -> false, updates::add, partial -> {
            download(partial, (range, timeout) -> {
                assertEquals(range(saved - OVERLAP, APK.length), range);
                return partial(saved - OVERLAP, APK.length);
            }, null, false, new AtomicLong(), updates::add);
        }, candidate -> {
            assertArrayEquals(APK, Files.readAllBytes(candidate.toPath()));
            verified.incrementAndGet();
        });
        assertEquals(saved, updates.getFirst().downloaded());
        assertNull(updates.getFirst().source());
        assertTrue(updates.stream().allMatch(progress -> progress.downloaded() >= saved));
        assertTrue(updates.getLast().verifying());
        assertEquals(resumed.readyFile(TARGET), ready);
        assertEquals(0, resumed.retained(TARGET));

        ApkUpdateCache reopened = new ApkUpdateCache(files, old);
        assertTrue(reopened.ready(TARGET));
        assertEquals(ready, reopened.prepare(TARGET, () -> false, ignored -> {}, ignored -> {
            throw new AssertionError("A verified cached APK can be installed offline");
        }, candidate -> verified.incrementAndGet()));
        assertEquals(2, verified.get());
    }

    @Test
    public void handlesChangedSourceBeforeAppendingAndVerifiesTheWholeApk() throws Exception {
        File file = temporary.newFile();
        int saved = 67_123;
        int start = saved - OVERLAP;
        Files.write(file.toPath(), Arrays.copyOf(APK, saved));
        byte[] replacement = APK.clone();
        replacement[start] ^= 1;
        List<String> requests = new ArrayList<>();
        List<UpdateDownload.Progress> updates = new ArrayList<>();
        download(file, (range, timeout) -> {
            requests.add("origin " + range);
            assertEquals(saved, file.length());
            return partial(start, APK.length);
        }, (range, timeout) -> {
            requests.add("mirror " + range);
            return partial(start, APK.length, new ByteArrayInputStream(replacement, start, APK.length - start));
        }, false, new AtomicLong(), updates::add);
        assertEquals(List.of("mirror " + range(start, APK.length), "origin " + range(start, APK.length)), requests);
        assertTrue(updates.stream().allMatch(progress -> progress.downloaded() >= saved));
        assertArrayEquals(APK, Files.readAllBytes(file.toPath()));

        byte[] corrupted = Arrays.copyOf(APK, saved);
        corrupted[0] ^= 1;
        Files.write(file.toPath(), corrupted);
        requests.clear();
        download(file, (range, timeout) -> {
            requests.add(range);
            return partial(requests.size() == 1 ? start : 0, APK.length);
        }, null, false, new AtomicLong(), ignored -> {});
        assertEquals(List.of(range(start, APK.length), range(0, APK.length)), requests);
        assertArrayEquals(APK, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void validatesPartialAndUnsatisfiableHeadersAndCanUseAValidFullResponse() throws Exception {
        File file = temporary.newFile();
        int saved = 12_345;
        int start = saved - OVERLAP;
        byte[] retained = Arrays.copyOf(APK, saved);
        for (Reply invalid : List.of(new Reply(206, "bytes 0-10/11", 11, null),
                                      new Reply(416, "bytes */" + (APK.length - 1), 0, null))) {
            Files.write(file.toPath(), retained);
            assertThrows(IOException.class, () -> download(file, (range, timeout) -> {
                assertEquals(range(start, APK.length), range);
                return invalid;
            }, null, false, new AtomicLong(), ignored -> {}));
            assertArrayEquals(retained, Files.readAllBytes(file.toPath()));
        }

        List<String> requests = new ArrayList<>();
        List<UpdateDownload.Progress> reports = new ArrayList<>();
        download(file, (range, timeout) -> {
            requests.add(range);
            if (range != null) return new Reply(416, "bytes */" + APK.length, 0, null);
            return new Reply(HttpURLConnection.HTTP_OK, null, APK.length, new ByteArrayInputStream(APK));
        }, null, false, new AtomicLong(), reports::add);
        assertEquals(Arrays.asList(range(start, APK.length), null), requests);
        assertEquals(saved, reports.getFirst().downloaded());
        assertEquals(0, reports.get(1).downloaded());
        assertArrayEquals(APK, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void slowResumedApkUsesOneOriginSampleWithoutDownloadingThePrefixAgain() throws Exception {
        File file = temporary.newFile();
        int saved = 65_789;
        int start = saved - OVERLAP;
        int continued = saved + 27 * 1024;
        int sampleStart = continued - OVERLAP;
        int sampleEnd = continued + 16 * 1024;
        Files.write(file.toPath(), Arrays.copyOf(APK, saved));
        AtomicLong clock = new AtomicLong();
        List<String> requests = new ArrayList<>();
        UpdateDownload.PartFactory mirror = (range, timeout) -> {
            requests.add("mirror " + range);
            assertEquals(0, timeout);
            return partial(start, APK.length, slow(clock, start, APK.length, 300));
        };
        UpdateDownload.PartFactory origin = (range, timeout) -> {
            requests.add("origin " + range);
            if (timeout > 0) {
                assertEquals(3_500, timeout);
                assertEquals(continued, file.length());
                return partial(sampleStart, sampleEnd, slow(clock, sampleStart, sampleEnd, 25));
            }
            assertEquals(sampleEnd, file.length());
            return partial(sampleEnd - OVERLAP, APK.length);
        };
        download(file, origin, mirror, true, clock, ignored -> {});
        assertEquals(List.of("mirror " + range(start, APK.length), "origin " + range(sampleStart, sampleEnd),
            "origin " + range(sampleEnd - OVERLAP, APK.length)), requests);
        assertArrayEquals(APK, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void switchesAtTheSavedPositionIfThePreferredSourceSlowsWithoutDisconnecting() throws Exception {
        File file = temporary.newFile();
        int sample = 16 * 1024;
        AtomicLong clock = new AtomicLong();
        List<UpdateDownload.Progress> reports = new ArrayList<>();
        List<String> requests = new ArrayList<>();
        UpdateDownload.PartFactory mirror = (range, timeout) -> {
            assertEquals(0, timeout);
            requests.add("mirror " + range);
            return partial(0, APK.length, new ByteArrayInputStream(APK) {
                @Override public synchronized int read(byte[] buffer, int offset, int length) {
                    int read = super.read(buffer, offset, Math.min(length, 1024));
                    clock.addAndGet(pos <= sample ? 1 : 360);
                    return read;
                }
            });
        };
        UpdateDownload.PartFactory origin = (range, timeout) -> {
            requests.add("origin " + range);
            int saved = Math.toIntExact(file.length());
            int start = saved - OVERLAP;
            assertTrue(saved > sample);
            if (timeout > 0) {
                assertEquals(range(start, saved + sample), range);
                return partial(start, saved + sample, slow(clock, start, saved + sample, 50));
            }
            assertEquals(range(start, APK.length), range);
            return partial(start, APK.length);
        };
        download(file, origin, mirror, true, clock, reports::add);
        assertEquals(3, requests.size());
        assertEquals("mirror " + range(0, APK.length), requests.getFirst());
        assertTrue(reports.stream().noneMatch(progress -> progress.downloaded() == 0 && progress.source() != null));
        assertEquals(UpdateDownload.Source.ORIGIN, reports.getLast().source());
        assertArrayEquals(APK, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void keepsTheFasterSourceWhenBothRemainSlow() throws Exception {
        File file = temporary.newFile();
        int sample = 16 * 1024;
        AtomicLong clock = new AtomicLong();
        AtomicInteger originCalls = new AtomicInteger();
        AtomicInteger mirrorCalls = new AtomicInteger();
        UpdateDownload.PartFactory mirror = (range, timeout) -> {
            assertEquals(0, timeout);
            int start = mirrorCalls.incrementAndGet() == 1 ? 0 : Math.toIntExact(file.length()) - OVERLAP;
            assertEquals(range(start, APK.length), range);
            return partial(start, APK.length, slow(clock, start, APK.length, 120));
        };
        UpdateDownload.PartFactory origin = (range, timeout) -> {
            originCalls.incrementAndGet();
            assertEquals(3_500, timeout);
            int saved = Math.toIntExact(file.length());
            int start = saved - OVERLAP;
            assertEquals(range(start, saved + sample), range);
            return partial(start, saved + sample, slow(clock, start, saved + sample, 160));
        };
        download(file, origin, mirror, true, clock, ignored -> {});
        assertEquals(1, originCalls.get());
        assertEquals(2, mirrorCalls.get());
        assertTrue(clock.get() > 30_000);
        assertArrayEquals(APK, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void verifiesAndMigratesLegacyApkAndCleansOnlyInactiveUnsharedDigests() throws Exception {
        File files = temporary.newFolder("files");
        File cache = temporary.newFolder("cache");
        ApkUpdateCache state = new ApkUpdateCache(files, cache);
        File legacyDir = new File(cache, "fitness-apk-updates");
        assertTrue(legacyDir.mkdir());
        File legacy = new File(legacyDir, TARGET.version() + "-" + TARGET.sha256() + ".apk");
        Files.write(legacy.toPath(), APK);
        File abandoned = new File(legacyDir, "update-dead.apk");
        assertTrue(abandoned.createNewFile());
        state.prune(TARGET, true, null);
        assertFalse(abandoned.exists());
        assertTrue(state.ready(TARGET));
        File ready = state.prepare(TARGET, () -> false, ignored -> {}, ignored -> {
            throw new AssertionError("A valid legacy cache should be reused");
        }, ignored -> {});
        assertFalse(legacy.exists());
        assertTrue(ready.exists());

        UpdateManifest.Apk active = new UpdateManifest.Apk(16, "2.1", "0".repeat(64), APK.length);
        File partialDir = new File(files, "fitness-apk-updates/partial");
        assertTrue(partialDir.mkdir());
        File stale = new File(partialDir, TARGET.sha256() + ".apk");
        Files.write(stale.toPath(), Arrays.copyOf(APK, 100));
        File current = new File(partialDir, active.sha256() + ".apk");
        Files.write(current.toPath(), Arrays.copyOf(APK, 100));
        state.prune(active, true, ready);
        assertFalse(stale.exists());
        assertTrue(current.exists());
        assertTrue(ready.exists());
        state.prune(active, true, null);
        assertFalse(ready.exists());
        assertTrue(current.exists());
    }

    @Test
    public void corruptedCompletedApkAndWrongPackageNeverBecomeInstallable() throws Exception {
        ApkUpdateCache state = new ApkUpdateCache(temporary.newFolder("files"), temporary.newFolder("cache"));
        File ready = state.readyFile(TARGET);
        assertTrue(ready.getParentFile().mkdirs());
        byte[] corrupted = APK.clone();
        corrupted[0] ^= 1;
        Files.write(ready.toPath(), corrupted);
        AtomicInteger checks = new AtomicInteger();
        assertThrows(IOException.class, () -> state.prepare(TARGET, () -> false, ignored -> {}, file -> {
            assertFalse(ready.exists());
            download(file, (range, timeout) -> partial(0, APK.length), null, false, new AtomicLong(), ignored -> {});
        }, candidate -> {
            checks.incrementAndGet();
            assertArrayEquals(APK, Files.readAllBytes(candidate.toPath()));
            throw new IOException("Wrong package signer");
        }));
        assertEquals(1, checks.get());
        assertFalse(ready.exists());
        assertEquals(0, state.retained(TARGET));
    }

    private static void download(File file, UpdateDownload.PartFactory origin, UpdateDownload.PartFactory mirror,
                                 boolean compare, AtomicLong time, Consumer<UpdateDownload.Progress> progress) throws IOException {
        new UpdateDownload(originOnly -> new UpdateDownload.Routes(() -> {}, origin, originOnly ? null : mirror, compare),
            file, TARGET.bytes(), TARGET.sha256(), () -> false, progress, time::get, ignored -> {}, OVERLAP).download();
    }

    private static String range(int start, int end) {
        return "bytes=" + start + "-" + (end - 1);
    }

    private static Reply partial(int start, int end) {
        return partial(start, end, new ByteArrayInputStream(APK, start, end - start));
    }

    private static Reply partial(int start, int end, InputStream body) {
        return new Reply(206, "bytes " + start + "-" + (end - 1) + "/" + APK.length, end - start, body);
    }

    private static InputStream slow(AtomicLong time, int start, int end, long millisecondsPerKiB) {
        return new ByteArrayInputStream(APK, start, end - start) {
            @Override
            public synchronized int read(byte[] buffer, int offset, int length) {
                time.addAndGet(millisecondsPerKiB);
                return super.read(buffer, offset, Math.min(length, 1024));
            }
        };
    }

    private record Reply(int status, String contentRange, long length, InputStream body) implements UpdateTransport.PartResponse {
        @Override public String header(String name) { return name.equals("Content-Range") ? contentRange : null; }
        @Override public void close() {}
    }
}
