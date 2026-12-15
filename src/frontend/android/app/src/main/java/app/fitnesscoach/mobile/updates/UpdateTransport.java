package app.fitnesscoach.mobile.updates;

import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.SystemClock;
import java.io.File;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InterruptedIOException;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.GeneralSecurityException;
import java.security.PublicKey;
import java.util.List;
import java.util.Map;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import javax.net.ssl.HttpsURLConnection;
import okhttp3.HttpUrl;

class UpdateTransport {
    static final String BASE = "https://fitness-coach.tail2aef4f.ts.net/api/v1/updates/android";

    static final class MeteredNetworkException extends IOException {}
    static final class OfflineException extends IOException {}
    static final class NetworkChangedException extends IOException {}

    static final class ManifestResponse {
        private final byte[] envelope;
        private final Map<String, List<String>> headers;

        ManifestResponse(byte[] envelope, Map<String, List<String>> headers) {
            this.envelope = envelope;
            this.headers = headers;
        }

        UpdateRelease verify(PublicKey key) throws IOException, GeneralSecurityException {
            return UpdateRelease.verify(envelope, key, headers);
        }
    }

    private final ConnectivityManager connectivity;

    UpdateTransport(ConnectivityManager connectivity) {
        this.connectivity = connectivity;
    }

    Network activeNetwork() throws OfflineException {
        Network network = connectivity.getActiveNetwork();
        if (!connected(network)) throw new OfflineException();
        return network;
    }

    boolean connected(Network network) {
        NetworkCapabilities capabilities = network == null ? null : connectivity.getNetworkCapabilities(network);
        return capabilities != null && capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET);
    }

    ManifestResponse fetchManifest(Network network) throws IOException {
        HttpsURLConnection connection = open(network, BASE + "/manifest.json");
        connection.setRequestProperty(UpdateRelease.MIRROR_HINTS, "1");
        try {
            int status = connection.getResponseCode();
            if (status != HttpURLConnection.HTTP_OK) throw new IOException("Unexpected update manifest response");
            try (InputStream input = withManifestDeadline(connection.getInputStream())) {
                byte[] envelope = UpdateArchive.readBounded(input, UpdateManifest.MAX_ENVELOPE_BYTES);
                return new ManifestResponse(envelope, connection.getHeaderFields());
            }
        } finally {
            connection.disconnect();
        }
    }

    void requireDownloadNetwork(Network network, boolean allowMetered) throws IOException {
        downloadCapabilities(network, allowMetered);
    }

    private NetworkCapabilities downloadCapabilities(Network network, boolean allowMetered) throws IOException {
        NetworkCapabilities capabilities = connectivity.getNetworkCapabilities(network);
        if (capabilities == null || !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)) {
            throw new OfflineException();
        }
        if (!allowMetered && !capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED)) {
            throw new MeteredNetworkException();
        }
        return capabilities;
    }

    void fetchArchive(boolean allowMetered, UpdateRelease release, File target, UpdateDownload.Cancellation cancellation,
                      Consumer<UpdateDownload.Progress> progress) throws IOException {
        UpdateManifest manifest = release.manifest();
        String digest = manifest.webSha256();
        fetchArtifact(digest, manifest.webBytes(), "/bundles/" + digest + ".zip", release.webMirror(), target,
            allowMetered, cancellation, cancellation::canceled, progress, 0);
    }

    void fetchApk(UpdateRelease release, File target, boolean allowMetered, UpdateDownload.Cancellation cancellation,
                  BooleanSupplier canceled, Consumer<UpdateDownload.Progress> progress) throws IOException {
        UpdateManifest.Apk apk = release.manifest().apk();
        String digest = apk.sha256();
        fetchArtifact(digest, apk.bytes(), "/packages/" + digest + ".apk", release.apkMirror(), target,
            allowMetered, cancellation, canceled, progress, UpdateDownload.APK_RESUME_OVERLAP_BYTES);
    }

    private void fetchArtifact(String digest, long bytes, String path, UpdateMirror.Hint hint, File target, boolean allowMetered,
                               UpdateDownload.Cancellation cancellation, BooleanSupplier canceled,
                               Consumer<UpdateDownload.Progress> progress,
                               int resumeOverlapBytes) throws IOException {
        HttpUrl origin = HttpUrl.get(BASE + path);
        UpdateMirror.ColdRecovery recovery = new UpdateMirror.ColdRecovery(digest);
        new UpdateDownload(originOnly -> downloadRoutes(origin, hint, recovery, allowMetered, originOnly, cancellation,
                canceled, resumeOverlapBytes > 0),
            target, bytes, digest, canceled, progress, SystemClock::elapsedRealtime,
            UpdateDownload::sleep, resumeOverlapBytes).download();
    }

    private UpdateDownload.Routes downloadRoutes(HttpUrl origin, UpdateMirror.Hint hint, UpdateMirror.ColdRecovery recovery,
                                                 boolean allowMetered, boolean originOnly,
                                                 UpdateDownload.Cancellation cancellation, BooleanSupplier canceled,
                                                 boolean compareMetered) throws IOException {
        Network network = activeNetwork();
        NetworkCapabilities capabilities = downloadCapabilities(network, allowMetered);
        NetworkCheck check = () -> {
            Network current = activeNetwork();
            requireDownloadNetwork(current, allowMetered);
            if (!network.equals(current)) throw new NetworkChangedException();
        };
        UpdateMirror requests = new UpdateMirror(UpdateMirror.client(network));
        UpdateDownload.PartFactory mirror = originOnly ? null
            : requests.artifact(recovery, hint, check, canceled, SystemClock::elapsedRealtime, cancellation);
        requireNotCanceled(canceled);
        check.run();
        boolean compare = compareMetered || capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED);
        return new UpdateDownload.Routes(check,
            requests.parts(origin, false, check, canceled, SystemClock::elapsedRealtime, cancellation),
            mirror,
            compare);
    }

    static void requireNotCanceled(BooleanSupplier canceled) throws InterruptedIOException {
        if (canceled.getAsBoolean()) throw new InterruptedIOException("Update download canceled");
    }

    private static HttpsURLConnection open(Network network, String address) throws IOException {
        HttpsURLConnection connection = (HttpsURLConnection) network.openConnection(new URL(address));
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        connection.setConnectTimeout(20_000);
        connection.setReadTimeout(20_000);
        connection.setRequestProperty("Accept-Encoding", "identity");
        return connection;
    }

    private static InputStream withManifestDeadline(InputStream input) {
        long deadline = SystemClock.elapsedRealtime() + 15_000;
        return new FilterInputStream(input) {
            @Override
            public int read(byte[] buffer, int offset, int length) throws IOException {
                if (SystemClock.elapsedRealtime() >= deadline) throw new IOException("Update manifest timed out");
                return super.read(buffer, offset, length);
            }
        };
    }

    interface PartResponse extends AutoCloseable {
        int status();
        long length();
        String header(String name);
        InputStream body() throws IOException;
        default void abort() {}
        @Override void close();
    }

    @FunctionalInterface
    interface NetworkCheck {
        void run() throws IOException;
    }
}
