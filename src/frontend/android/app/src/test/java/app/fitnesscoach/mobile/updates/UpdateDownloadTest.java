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
import java.io.InterruptedIOException;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class UpdateDownloadTest {
    private static final int SAMPLE_BYTES = 32 * 1024;
    private static final byte[] ARCHIVE = new byte[160 * 1024];
    static {
        for (int i = 0; i < ARCHIVE.length; i++) ARCHIVE[i] = (byte) (i % 251);
    }
    private static final String DIGEST = UpdateArchive.hex(UpdateArchive.sha256().digest(ARCHIVE));

    @Rule public TemporaryFolder temporary = new TemporaryFolder();

    @Test
    public void steadyTransfersOutliveTheOldFiveMinuteDeadline() throws Exception {
        File file = temporary.newFile();
        AtomicLong time = new AtomicLong();
        List<UpdateDownload.Progress> updates = new ArrayList<>();
        UpdateDownload.PartFactory origin = (range, timeout) -> {
            assertEquals(0, timeout);
            assertEquals(range(0, ARCHIVE.length), range);
            return ranged(0, ARCHIVE.length, new ByteArrayInputStream(ARCHIVE) {
                @Override public synchronized int read(byte[] buffer, int offset, int length) {
                    time.addAndGet(9_000);
                    return super.read(buffer, offset, Math.min(length, 1024));
                }
            });
        };

        download(file, originOnly -> routes(origin, null, false), () -> false, updates::add, time, ignored -> {
            throw new AssertionError("A continuously active transfer has no retry");
        });

        assertTrue(time.get() > 300_000);
        assertArrayEquals(ARCHIVE, Files.readAllBytes(file.toPath()));
        assertEquals(1024, updates.get(1).downloaded());
        assertEquals(UpdateDownload.Source.ORIGIN, updates.get(1).source());
        assertTrue(updates.getLast().verifying());
        assertEquals(100, updates.getLast().percentage());
        assertFalse(updates.get(updates.size() - 2).verifying());
    }

    @Test
    public void fastMirrorFinishesOnTheFirstResponseWithoutProbingOrigin() throws Exception {
        File file = temporary.newFile();
        List<String> requests = new ArrayList<>();
        UpdateDownload.PartFactory mirror = (range, timeout) -> {
            assertEquals(0, timeout);
            requests.add(range);
            return ranged(0, ARCHIVE.length);
        };
        UpdateDownload.PartFactory origin = (range, timeout) -> {
            throw new AssertionError("The fast mirror should not wait for the origin");
        };

        download(file, ignored -> routes(origin, mirror, true), () -> false, ignored -> {}, new AtomicLong(), ignored -> {});

        assertEquals(List.of(range(0, ARCHIVE.length)), requests);
        assertArrayEquals(ARCHIVE, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void slowFullMirrorResponseIsKeptWhenTheMirrorCannotResume() throws Exception {
        File file = temporary.newFile();
        AtomicLong time = new AtomicLong();
        List<String> requests = new ArrayList<>();
        UpdateDownload.PartFactory mirror = (range, timeout) -> {
            assertEquals(0, timeout);
            requests.add(range);
            return new Reply(200, null, ARCHIVE.length, slow(time));
        };
        UpdateDownload.PartFactory origin = (range, timeout) -> {
            throw new AssertionError("Keep a full response that cannot be resumed");
        };

        download(file, ignored -> routes(origin, mirror, true), () -> false, ignored -> {}, time, ignored -> {});

        assertTrue(time.get() > 8_000);
        assertEquals(List.of(range(0, ARCHIVE.length)), requests);
        assertArrayEquals(ARCHIVE, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void slowMirrorProbesOriginAtTheSavedOffsetAndKeepsTheSample() throws Exception {
        File file = temporary.newFile();
        AtomicLong time = new AtomicLong();
        List<String> requests = new ArrayList<>();
        int saved = 3 * 1024;
        int sampleEnd = saved + SAMPLE_BYTES;
        UpdateDownload.PartFactory mirror = (range, timeout) -> {
            assertEquals(0, timeout);
            requests.add("mirror " + range);
            return ranged(0, ARCHIVE.length, slow(time));
        };
        UpdateDownload.PartFactory origin = (range, timeout) -> {
            requests.add("origin " + range);
            if (timeout > 0) {
                assertEquals(5_500, timeout);
                assertEquals(saved, file.length());
                return ranged(saved, sampleEnd);
            }
            assertEquals(sampleEnd, file.length());
            return ranged(sampleEnd, ARCHIVE.length);
        };

        download(file, originOnly -> routes(origin, mirror, true), () -> false, ignored -> {}, time, ignored -> {});

        assertEquals(List.of("mirror " + range(0, ARCHIVE.length), "origin " + range(saved, sampleEnd),
            "origin " + range(sampleEnd, ARCHIVE.length)), requests);
        assertArrayEquals(ARCHIVE, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void headersWithoutOriginBytesKeepTheMirrorAndDoNotTriggerAnotherProbe() throws Exception {
        File file = temporary.newFile();
        AtomicLong time = new AtomicLong();
        List<String> requests = new ArrayList<>();
        List<UpdateDownload.Progress> reports = new ArrayList<>();
        int saved = 3 * 1024;
        int sampleEnd = saved + SAMPLE_BYTES;
        UpdateDownload.PartFactory mirror = (range, timeout) -> {
            assertEquals(0, timeout);
            requests.add("mirror " + range);
            return requests.size() == 1 ? ranged(0, ARCHIVE.length, slow(time)) : ranged(saved, ARCHIVE.length);
        };
        UpdateDownload.PartFactory origin = (range, timeout) -> {
            assertEquals(5_500, timeout);
            assertEquals(saved, file.length());
            requests.add("origin " + range);
            return ranged(saved, sampleEnd, InputStream.nullInputStream());
        };

        download(file, ignored -> routes(origin, mirror, true), () -> false, reports::add, time, ignored -> {});

        assertEquals(List.of("mirror " + range(0, ARCHIVE.length), "origin " + range(saved, sampleEnd),
            "mirror " + range(saved, ARCHIVE.length)), requests);
        assertTrue(reports.stream().noneMatch(progress -> progress.source() == UpdateDownload.Source.ORIGIN));
        assertArrayEquals(ARCHIVE, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void reopensOnTheNewNetworkAtTheLastReceivedByte() throws Exception {
        File file = temporary.newFile();
        AtomicLong time = new AtomicLong();
        AtomicBoolean changed = new AtomicBoolean();
        List<String> requests = new ArrayList<>();
        int firstBytes = 1024;
        UpdateDownload.Routes first = new UpdateDownload.Routes(() -> {
            if (changed.get()) throw new UpdateTransport.NetworkChangedException();
        }, (range, timeout) -> {
            requests.add(range);
            return ranged(0, ARCHIVE.length, new ByteArrayInputStream(ARCHIVE) {
                @Override public synchronized int read(byte[] buffer, int offset, int length) {
                    return super.read(buffer, offset, Math.min(length, firstBytes));
                }
            });
        }, null, false);
        UpdateDownload.Routes next = routes((range, timeout) -> {
            requests.add(range);
            return ranged(firstBytes, ARCHIVE.length);
        }, null, false);

        download(file, originOnly -> changed.get() ? next : first, () -> false, progress -> {
            if (progress.downloaded() == firstBytes) {
                changed.set(true);
                time.addAndGet(500);
            }
        }, time, ignored -> {});

        assertEquals(List.of(range(0, ARCHIVE.length), range(firstBytes, ARCHIVE.length)), requests);
        assertArrayEquals(ARCHIVE, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void laterWorkerResumesTheBytesSavedBeforeCancellation() throws Exception {
        File file = temporary.newFile();
        AtomicBoolean canceled = new AtomicBoolean();
        int interruptedAt = ARCHIVE.length - 17;
        UpdateDownload.PartFactory first = (range, timeout) -> ranged(0, ARCHIVE.length,
            new ByteArrayInputStream(ARCHIVE, 0, interruptedAt));
        assertThrows(InterruptedIOException.class, () -> download(file, ignored -> routes(first, null, false),
            canceled::get, progress -> {
                if (progress.downloaded() == interruptedAt) canceled.set(true);
            }, new AtomicLong(), ignored -> {}));
        int prefix = Math.toIntExact(file.length());
        assertEquals(interruptedAt, prefix);

        List<UpdateDownload.Progress> updates = new ArrayList<>();
        UpdateDownload.PartFactory next = (range, timeout) -> {
            assertEquals(range(prefix, ARCHIVE.length), range);
            return ranged(prefix, ARCHIVE.length);
        };
        download(file, ignored -> routes(next, null, false), () -> false, updates::add, new AtomicLong(), ignored -> {});

        assertEquals(prefix, updates.getFirst().downloaded());
        assertNull(updates.getFirst().source());
        assertArrayEquals(ARCHIVE, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void aCompleteFileFromAClosedProcessMustPassVerificationBeforeAnyUse() throws Exception {
        File file = temporary.newFile();
        Files.write(file.toPath(), ARCHIVE);
        List<UpdateDownload.Progress> updates = new ArrayList<>();
        download(file, ignored -> {
            throw new AssertionError("The complete file can be verified locally");
        }, () -> false, updates::add, new AtomicLong(), ignored -> {});
        assertEquals(List.of(new UpdateDownload.Progress(ARCHIVE.length, ARCHIVE.length, null, true)), updates);

        byte[] corrupt = ARCHIVE.clone();
        corrupt[0] ^= 1;
        Files.write(file.toPath(), corrupt);
        assertThrows(UpdateTransport.OfflineException.class, () -> download(file, ignored -> {
            throw new UpdateTransport.OfflineException();
        }, () -> false, updates::add, new AtomicLong(), ignored -> {}));
        assertEquals(0, file.length());
    }

    @Test
    public void meteredRejectionPreservesTheSavedPrefixWithoutOpeningAResponse() throws Exception {
        File file = temporary.newFile();
        byte[] prefix = Arrays.copyOf(ARCHIVE, 19);
        Files.write(file.toPath(), prefix);
        UpdateDownload.Routes metered = new UpdateDownload.Routes(() -> {
            throw new UpdateTransport.MeteredNetworkException();
        }, (range, timeout) -> {
            throw new AssertionError("A restricted download must not open a response");
        }, null, true);
        assertThrows(UpdateTransport.MeteredNetworkException.class, () -> download(file, ignored -> metered,
            () -> false, ignored -> {}, new AtomicLong(), ignored -> {}));
        assertArrayEquals(prefix, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void alternateCanResumeWhenMirrorIgnoresTheRange() throws Exception {
        File file = temporary.newFile();
        int prefix = 12_345;
        Files.write(file.toPath(), Arrays.copyOf(ARCHIVE, prefix));
        UpdateDownload.PartFactory mirror = (range, timeout) -> new Reply(200, null, ARCHIVE.length, null) {
            @Override public InputStream body() {
                throw new AssertionError("Use a source that preserves the range before discarding a prefix");
            }
        };
        UpdateDownload.PartFactory origin = (range, timeout) -> {
            assertEquals(range(prefix, ARCHIVE.length), range);
            return ranged(prefix, ARCHIVE.length);
        };
        download(file, ignored -> routes(origin, mirror, false), () -> false, ignored -> {}, new AtomicLong(), ignored -> {});
        assertArrayEquals(ARCHIVE, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void fullResponseFromTheOnlySourceRestartsOnceWithoutAppendingToThePrefix() throws Exception {
        File file = temporary.newFile();
        int prefix = 1000;
        Files.write(file.toPath(), Arrays.copyOf(ARCHIVE, prefix));
        List<String> requests = new ArrayList<>();
        List<UpdateDownload.Progress> updates = new ArrayList<>();
        UpdateDownload.PartFactory origin = (range, timeout) -> {
            requests.add(range);
            return new Reply(200, null, ARCHIVE.length, new ByteArrayInputStream(ARCHIVE));
        };
        download(file, ignored -> routes(origin, null, false), () -> false, updates::add, new AtomicLong(), ignored -> {});
        assertEquals(List.of(range(prefix, ARCHIVE.length)), requests);
        assertEquals(prefix, updates.getFirst().downloaded());
        assertEquals(0, updates.get(1).downloaded());
        assertNull(updates.get(1).source());
        assertArrayEquals(ARCHIVE, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void retriesWithoutRangeIfTheOnlySourceExplicitlyRejectsIt() throws Exception {
        File file = temporary.newFile();
        int prefix = 1_000;
        Files.write(file.toPath(), Arrays.copyOf(ARCHIVE, prefix));
        UpdateDownload.PartFactory origin = (range, timeout) -> {
            if (range == null) return new Reply(200, null, ARCHIVE.length, new ByteArrayInputStream(ARCHIVE));
            assertEquals(range(prefix, ARCHIVE.length), range);
            return new Reply(416, "bytes */" + ARCHIVE.length, 0, null);
        };
        download(file, ignored -> routes(origin, null, false), () -> false, ignored -> {}, new AtomicLong(), ignored -> {});
        assertArrayEquals(ARCHIVE, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void partialBodyFailureRetainsTheValidatedRangePrefixAcrossTheSourceSwitch() throws Exception {
        File file = temporary.newFile();
        int prefix = 1_000;
        UpdateDownload.PartFactory mirror = (range, timeout) -> ranged(0, ARCHIVE.length,
            new ByteArrayInputStream(ARCHIVE, 0, prefix));
        UpdateDownload.PartFactory origin = (range, timeout) -> {
            assertEquals(range(prefix, ARCHIVE.length), range);
            return ranged(prefix, ARCHIVE.length);
        };
        download(file, ignored -> routes(origin, mirror, false), () -> false, ignored -> {}, new AtomicLong(), ignored -> {});
        assertArrayEquals(ARCHIVE, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void stalledAndMalformedResponsesAreBoundedAndDoNotAppend() throws Exception {
        File file = temporary.newFile();
        int prefix = 5;
        byte[] retained = Arrays.copyOf(ARCHIVE, prefix);
        Files.write(file.toPath(), retained);
        List<String> requests = new ArrayList<>();
        List<Long> waits = new ArrayList<>();
        UpdateDownload.PartFactory origin = (range, timeout) -> {
            requests.add(range);
            if (requests.size() == 1) throw new java.net.SocketTimeoutException("No bytes");
            return ranged(prefix + 1, ARCHIVE.length);
        };

        assertThrows(IOException.class, () -> download(file, ignored -> routes(origin, null, false), () -> false,
            ignored -> {}, new AtomicLong(), waits::add));

        assertEquals(List.of(400L, 800L), waits);
        assertEquals(List.of(range(prefix, ARCHIVE.length), range(prefix, ARCHIVE.length), range(prefix, ARCHIVE.length)), requests);
        assertArrayEquals(retained, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void corruptPrefixIsDiscardedAndOnlyOneCleanOriginAttemptCanVerify() throws Exception {
        File file = temporary.newFile();
        byte[] corrupt = Arrays.copyOf(ARCHIVE, 50);
        corrupt[0] ^= 1;
        Files.write(file.toPath(), corrupt);
        List<String> requests = new ArrayList<>();
        List<Boolean> modes = new ArrayList<>();

        download(file, originOnly -> {
            modes.add(originOnly);
            return routes((range, timeout) -> {
                requests.add(range);
                return ranged(originOnly ? 0 : corrupt.length, ARCHIVE.length);
            }, null, false);
        }, () -> false, ignored -> {}, new AtomicLong(), ignored -> {});

        assertEquals(List.of(false, true), modes);
        assertEquals(List.of(range(corrupt.length, ARCHIVE.length), range(0, ARCHIVE.length)), requests);
        assertArrayEquals(ARCHIVE, Files.readAllBytes(file.toPath()));
    }

    @Test
    public void wrongFullDigestCannotLeaveAReusableFile() throws Exception {
        File file = temporary.newFile();
        byte[] corrupt = ARCHIVE.clone();
        corrupt[0] ^= 1;
        UpdateDownload.PartFactory origin = (range, timeout) -> ranged(0, ARCHIVE.length, new ByteArrayInputStream(corrupt));
        assertThrows(UpdateArchive.InvalidArchiveException.class, () -> download(file, ignored -> routes(origin, null, false),
            () -> false, ignored -> {}, new AtomicLong(), ignored -> {}));
        assertEquals(0, file.length());
    }

    private static void download(File file, UpdateDownload.RoutesFactory routes, BooleanSupplier canceled,
                                 Consumer<UpdateDownload.Progress> progress, AtomicLong time, UpdateDownload.Delay wait)
        throws IOException {
        new UpdateDownload(routes, file, ARCHIVE.length, DIGEST, canceled, progress, time::get, wait, 0).download();
    }

    private static UpdateDownload.Routes routes(UpdateDownload.PartFactory origin, UpdateDownload.PartFactory mirror,
                                                     boolean compare) {
        return new UpdateDownload.Routes(() -> {}, origin, mirror, compare);
    }

    private static Reply ranged(int offset, int end) {
        return ranged(offset, end, new ByteArrayInputStream(ARCHIVE, offset, end - offset));
    }

    private static Reply ranged(int offset, int end, InputStream content) {
        return new Reply(206, "bytes " + offset + "-" + (end - 1) + "/" + ARCHIVE.length, end - offset, content);
    }

    private static InputStream slow(AtomicLong time) {
        return new ByteArrayInputStream(ARCHIVE) {
            @Override public synchronized int read(byte[] buffer, int offset, int length) {
                time.addAndGet(3_000);
                return super.read(buffer, offset, Math.min(length, 1024));
            }
        };
    }

    private static String range(int offset, int end) {
        return "bytes=" + offset + "-" + (end - 1);
    }

    private static class Reply implements UpdateTransport.PartResponse {
        private final int status;
        private final String contentRange;
        private final long length;
        private final InputStream body;

        Reply(int status, String contentRange, long length, InputStream body) {
            this.status = status;
            this.contentRange = contentRange;
            this.length = length;
            this.body = body;
        }

        @Override public int status() { return status; }
        @Override public long length() { return length; }
        @Override public String header(String name) { return name.equals("Content-Range") ? contentRange : null; }
        @Override public InputStream body() { return body; }
        @Override public void close() {}
    }
}
