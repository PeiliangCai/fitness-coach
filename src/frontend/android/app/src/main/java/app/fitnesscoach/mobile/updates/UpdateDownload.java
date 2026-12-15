package app.fitnesscoach.mobile.updates;

import java.io.EOFException;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.io.RandomAccessFile;
import java.net.HttpURLConnection;
import java.util.Arrays;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.function.LongSupplier;
import okhttp3.Call;

final class UpdateDownload {
    static final int APK_RESUME_OVERLAP_BYTES = 4 * 1024;
    private static final int SAMPLE_BYTES = 32 * 1024;
    private static final int SAMPLE_MIN_REMAINING = 4 * SAMPLE_BYTES;
    private static final long SAMPLE_TIMEOUT_MS = 5_500;
    private static final int APK_SAMPLE_BYTES = 16 * 1024;
    private static final long APK_SAMPLE_TIMEOUT_MS = 3_500;
    private static final long NETWORK_CHECK_INTERVAL_MS = 500;
    private static final long RATE_WINDOW_MS = 8_000;
    private static final double SLOW_BYTES_PER_MS = 128 * 1024 / 1_000.0;
    private static final double MIN_SPEEDUP = 2;
    private static final int FAILED_ATTEMPTS = 3;
    private static final int RANGE_NOT_SATISFIABLE = 416;

    enum Source {
        MIRROR("mirror"), ORIGIN("origin");

        final String label;
        Source(String label) { this.label = label; }
    }

    record Progress(long downloaded, long total, Source source, boolean verifying) {
        int percentage() { return (int) (downloaded * 100 / total); }
    }

    static final class Cancellation {
        private volatile boolean canceled;
        private Call call;

        boolean canceled() { return canceled; }

        synchronized void track(Call next) {
            call = next;
            if (canceled) next.cancel();
        }

        synchronized void release(Call finished) {
            if (call == finished) call = null;
        }

        synchronized void cancel() {
            canceled = true;
            if (call != null) call.cancel();
        }
    }

    @FunctionalInterface
    interface PartFactory {
        UpdateTransport.PartResponse open(String range, long previewTimeoutMs) throws IOException;
    }

    record Routes(UpdateTransport.NetworkCheck check, PartFactory origin, PartFactory mirror, boolean compareSources) {
        PartFactory part(Source source) { return source == Source.MIRROR ? mirror : origin; }
    }

    @FunctionalInterface
    interface RoutesFactory {
        Routes open(boolean originOnly) throws IOException;
    }

    @FunctionalInterface
    interface Delay {
        void sleep(long milliseconds) throws IOException;
    }

    private static final class UnsupportedRangeException extends IOException {
        UnsupportedRangeException() { super("Update source rejected download range"); }
    }

    private static final class ChangedPrefixException extends IOException {
        ChangedPrefixException() { super("Update source did not match the retained prefix"); }
    }

    private final RoutesFactory network;
    private final File target;
    private final long bytes;
    private final String digest;
    private final BooleanSupplier canceled;
    private final Consumer<Progress> progress;
    private final LongSupplier clock;
    private final Delay delay;
    private final int resumeOverlapBytes;
    private long nextNetworkCheck;
    private Source lastSource;
    private boolean usedMirror;

    UpdateDownload(RoutesFactory network, File target, long bytes, String digest, BooleanSupplier canceled,
                   Consumer<Progress> progress, LongSupplier clock, Delay delay, int resumeOverlapBytes) {
        this.network = network;
        this.target = target;
        this.bytes = bytes;
        this.digest = digest;
        this.canceled = canceled;
        this.progress = progress;
        this.clock = clock;
        this.delay = delay;
        this.resumeOverlapBytes = resumeOverlapBytes;
    }

    void download() throws IOException {
        UpdateTransport.requireNotCanceled(canceled);
        try (RandomAccessFile output = new RandomAccessFile(target, "rw")) {
            if (output.length() > bytes) output.setLength(0);
            long furthest = output.length();
            boolean resumed = furthest > 0;
            int failures = 0;
            Routes routes = null;
            Source source = Source.ORIGIN;
            boolean compare = false;
            boolean originOnly = false;
            if (furthest < bytes) report(furthest, false);

            while (true) {
                UpdateTransport.requireNotCanceled(canceled);
                if (output.length() == bytes) {
                    try {
                        report(bytes, true);
                        output.getFD().sync();
                        UpdateArchive.verify(target, bytes, digest, canceled);
                        return;
                    } catch (UpdateArchive.InvalidArchiveException invalid) {
                        output.setLength(0);
                        lastSource = null;
                        report(0, false);
                        if (originOnly || (!resumed && !usedMirror)) throw invalid;
                        originOnly = true;
                        routes = null;
                        furthest = 0;
                        failures = 0;
                    }
                }

                try {
                    if (routes == null) {
                        routes = network.open(originOnly);
                        source = routes.mirror() == null ? Source.ORIGIN : Source.MIRROR;
                        compare = source == Source.MIRROR && routes.compareSources();
                    }
                    double slowRate = copy(routes, source, output, routes.mirror() != null && failures == 0, compare);
                    if (slowRate > 0) {
                        compare = false;
                        if (appendFasterOriginSample(routes, output, slowRate)) source = Source.ORIGIN;
                    }
                } catch (UpdateTransport.OfflineException | UpdateTransport.MeteredNetworkException unavailable) {
                    throw unavailable;
                } catch (IOException failed) {
                    UpdateTransport.requireNotCanceled(canceled);
                    if (failed instanceof UpdateTransport.NetworkChangedException) {
                        routes = null;
                    } else if (routes != null) {
                        compare = false;
                        try {
                            routes.check().run();
                            source = source == Source.ORIGIN && routes.mirror() != null
                                ? Source.MIRROR : Source.ORIGIN;
                        } catch (UpdateTransport.NetworkChangedException changed) {
                            routes = null;
                        }
                    }
                    long retained = output.length();
                    if (retained > furthest) {
                        furthest = retained;
                        failures = 0;
                    }
                    if (++failures >= FAILED_ATTEMPTS) throw failed;
                    delay.sleep(400L * failures);
                }
            }
        }
    }

    private boolean appendFasterOriginSample(Routes routes, RandomAccessFile output, double mirrorRate) throws IOException {
        routes.check().run();
        long offset = output.length();
        long start = clock.getAsLong();
        int sampleBytes = resumeOverlapBytes > 0 ? APK_SAMPLE_BYTES : SAMPLE_BYTES;
        long sampleTimeout = resumeOverlapBytes > 0 ? APK_SAMPLE_TIMEOUT_MS : SAMPLE_TIMEOUT_MS;
        byte[] buffer = new byte[sampleBytes];
        long end = offset + buffer.length;
        // Probe a nonzero range and check as much of the retained APK boundary as the range allows.
        long requestStart = Math.max(1, requestStart(offset));
        boolean faster = false;
        try (UpdateTransport.PartResponse response = routes.origin().open(range(requestStart, end), sampleTimeout)) {
            try {
                if (accepts(response, requestStart, end)) {
                    InputStream input = response.body();
                    long payloadStart = clock.getAsLong();
                    nextNetworkCheck = payloadStart;
                    matchRetainedPrefix(routes, input, output, requestStart, offset);
                    int received = 0;
                    while (received < buffer.length && clock.getAsLong() - start < sampleTimeout) {
                        checkTransfer(routes);
                        int read = input.read(buffer, received, buffer.length - received);
                        if (read == -1) break;
                        received += read;
                    }
                    if (received == buffer.length && (response.length() != -1 || input.read() == -1)) {
                        long finished = clock.getAsLong();
                        long elapsed = Math.max(1, finished - payloadStart);
                        faster = finished - start <= sampleTimeout
                            && (double) received / elapsed >= mirrorRate * MIN_SPEEDUP;
                    } else {
                        response.abort();
                    }
                } else {
                    response.abort();
                }
            } catch (IOException error) {
                response.abort();
                throw error;
            }
        } catch (UpdateTransport.OfflineException | UpdateTransport.MeteredNetworkException
                 | UpdateTransport.NetworkChangedException unavailable) {
            throw unavailable;
        } catch (IOException unavailable) {
            // Keep the mirror when the origin cannot deliver the bounded sample.
        }
        UpdateTransport.requireNotCanceled(canceled);
        routes.check().run();
        if (faster) append(output, offset, buffer, buffer.length, Source.ORIGIN);
        return faster;
    }

    private double copy(Routes routes, Source source, RandomAccessFile output, boolean tryOtherSource, boolean compare)
        throws IOException {
        long offset = output.length();
        try {
            return copyResponse(routes, source, output, offset, true, tryOtherSource, compare);
        } catch (UnsupportedRangeException | ChangedPrefixException restart) {
            if (offset > 0 && tryOtherSource) throw restart;
            return copyResponse(routes, source, output, offset, false, false, compare);
        }
    }

    private double copyResponse(Routes routes, Source source, RandomAccessFile output, long offset, boolean requestedRange,
                                boolean tryOtherSource, boolean compare) throws IOException {
        routes.check().run();
        long requestStart = requestedRange ? requestStart(offset) : 0;
        String range = requestedRange ? range(requestStart, bytes) : null;
        try (UpdateTransport.PartResponse response = routes.part(source).open(range, 0)) {
            try {
                if (requestedRange && response.status() == RANGE_NOT_SATISFIABLE
                    && (resumeOverlapBytes == 0 || ("bytes */" + bytes).equals(response.header("Content-Range")))) {
                    throw new UnsupportedRangeException();
                }
                boolean ranged = accepts(response, requestStart, bytes);
                if (ranged && !requestedRange) throw new IOException("Unexpected partial response to a full download");
                if (!ranged && offset > 0) {
                    if (tryOtherSource) throw new IOException("Update source ignored resume range");
                    offset = 0;
                }
                byte[] buffer = new byte[UpdateArchive.BUFFER_BYTES];
                InputStream input = response.body();
                nextNetworkCheck = clock.getAsLong();
                if (ranged) matchRetainedPrefix(routes, input, output, requestStart, offset);
                long windowStart = clock.getAsLong();
                long windowOffset = offset;
                while (offset < bytes) {
                    checkTransfer(routes);
                    int read = input.read(buffer, 0, (int) Math.min(buffer.length, bytes - offset));
                    if (read == -1) throw new EOFException("Truncated update response");
                    if (read == 0) continue;
                    if (offset + read == bytes && response.length() == -1 && input.read() != -1) {
                        throw new IOException("Update response exceeded its declared range");
                    }
                    checkTransfer(routes);
                    append(output, offset, buffer, read, source);
                    offset += read;
                    // Reopening the mirror after a comparison must preserve the saved range.
                    if (compare && ranged && bytes - offset >= SAMPLE_MIN_REMAINING) {
                        long now = clock.getAsLong();
                        long elapsed = now - windowStart;
                        if (elapsed >= RATE_WINDOW_MS) {
                            double rate = (double) (offset - windowOffset) / elapsed;
                            if (rate < SLOW_BYTES_PER_MS) {
                                response.abort();
                                return rate;
                            }
                            windowStart = now;
                            windowOffset = offset;
                        }
                    }
                }
            } catch (IOException error) {
                response.abort();
                throw error;
            }
        }
        return 0;
    }

    private long requestStart(long offset) {
        return Math.max(0, offset - resumeOverlapBytes);
    }

    private void matchRetainedPrefix(Routes routes, InputStream input, RandomAccessFile output,
                                     long start, long offset) throws IOException {
        if (start == offset) return;
        // Mirror object validators are scoped to their URLs. Compare the saved boundary bytes
        // before joining representations, then verify the entire artifact against its signed digest.
        byte[] retained = new byte[(int) (offset - start)];
        byte[] returned = new byte[retained.length];
        output.seek(start);
        output.readFully(retained);
        int received = 0;
        while (received < returned.length) {
            checkTransfer(routes);
            int read = input.read(returned, received, returned.length - received);
            if (read == -1) throw new EOFException("Truncated update prefix");
            received += read;
        }
        if (!Arrays.equals(retained, returned)) throw new ChangedPrefixException();
    }

    private boolean accepts(UpdateTransport.PartResponse response, long offset, long end) throws IOException {
        String encoding = response.header("Content-Encoding");
        if (encoding != null && !"identity".equalsIgnoreCase(encoding)) {
            throw new IOException("Update source returned an encoded archive");
        }
        boolean ranged = response.status() == HttpURLConnection.HTTP_PARTIAL;
        String contentRange = response.header("Content-Range");
        if (ranged) {
            String expected = "bytes " + offset + "-" + (end - 1) + "/" + bytes;
            if (!expected.equals(contentRange)) throw new IOException("Unexpected update range");
        } else if (response.status() != HttpURLConnection.HTTP_OK || contentRange != null) {
            throw new IOException("Unexpected update response");
        }
        long length = response.length();
        if (length != -1 && length != (ranged ? end - offset : bytes)) {
            throw new IOException("Unexpected update length");
        }
        return ranged;
    }

    private void checkTransfer(Routes routes) throws IOException {
        UpdateTransport.requireNotCanceled(canceled);
        long now = clock.getAsLong();
        if (now >= nextNetworkCheck) {
            routes.check().run();
            nextNetworkCheck = now + NETWORK_CHECK_INTERVAL_MS;
        }
    }

    private void append(RandomAccessFile output, long offset, byte[] buffer, int read, Source source) throws IOException {
        UpdateTransport.requireNotCanceled(canceled);
        if (offset == 0 && output.length() > 0) {
            output.setLength(0);
            lastSource = null;
            report(0, false);
        }
        output.seek(offset);
        output.write(buffer, 0, read);
        lastSource = source;
        usedMirror |= source == Source.MIRROR;
        if (offset + read < bytes) report(offset + read, false);
    }

    private void report(long downloaded, boolean verifying) {
        progress.accept(new Progress(downloaded, bytes, lastSource, verifying));
    }

    private static String range(long offset, long end) {
        return "bytes=" + offset + "-" + (end - 1);
    }

    static void sleep(long milliseconds) throws IOException {
        try {
            Thread.sleep(milliseconds);
        } catch (InterruptedException error) {
            Thread.currentThread().interrupt();
            throw new InterruptedIOException("Update retry interrupted");
        }
    }
}
