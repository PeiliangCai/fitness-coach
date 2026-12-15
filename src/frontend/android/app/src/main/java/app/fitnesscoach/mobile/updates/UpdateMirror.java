package app.fitnesscoach.mobile.updates;

import android.net.Network;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.function.BooleanSupplier;
import java.util.function.LongSupplier;
import java.util.regex.Pattern;
import okhttp3.Authenticator;
import okhttp3.Call;
import okhttp3.CookieJar;
import okhttp3.HttpUrl;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import okhttp3.Response;
import org.json.JSONException;
import org.json.JSONTokener;

final class UpdateMirror {
    static final int MAX_URL_CHARS = 8192;
    private static final int LOOKUP_TIMEOUT_MS = 25_000;
    private static final int LOOKUP_MAX_BYTES = 12 * 1024;
    private static final int CONNECT_TIMEOUT_MS = 20_000;
    private static final int READ_TIMEOUT_MS = 10_000;
    private static final int ORIGIN_HEADERS_TIMEOUT_MS = 25_000;
    private static final int MIRROR_HEADERS_TIMEOUT_MS = 15_000;
    private static final int DIRECT_HEADERS_TIMEOUT_MS = 5_000;
    private static final int MAX_REDIRECTS = 5;
    private static final Pattern GITHUB_RELEASE = Pattern.compile(
        "https://github\\.com/[A-Za-z0-9-]+/[A-Za-z0-9_][A-Za-z0-9_.-]*/releases/download/[^/?#]+/[^/?#]+");
    private static final String GITHUB_ASSETS_HOST = "release-assets.githubusercontent.com";
    private static final ScheduledThreadPoolExecutor CONNECTION_DEADLINES = connectionDeadlines();

    private final OkHttpClient client;

    static final class Hint {
        static final Hint DISABLED = new Hint(null, null);

        private final HttpUrl permanent;
        private final HttpUrl direct;

        private Hint(HttpUrl permanent, HttpUrl direct) {
            this.permanent = permanent;
            this.direct = direct;
        }

        static Hint parse(String permanent, String direct) {
            HttpUrl asset = httpsUrl(permanent, null);
            return asset != null && asset.encodedQuery() == null
                ? new Hint(asset, httpsUrl(direct, null)) : DISABLED;
        }

        HttpUrl permanent() { return permanent; }

        Hint withoutDirect() {
            return direct == null ? this : new Hint(permanent, null);
        }
    }

    static final class ColdRecovery {
        private final String digest;
        private boolean attempted;
        private HttpUrl direct;

        ColdRecovery(String digest) {
            this.digest = digest;
        }
    }

    UpdateMirror(OkHttpClient client) {
        this.client = client;
    }

    static OkHttpClient.Builder clientBuilder() {
        // Capacitor registers a process-wide CookieHandler for its WebView session.
        return new OkHttpClient.Builder()
            .cookieJar(CookieJar.NO_COOKIES)
            .authenticator(Authenticator.NONE)
            .proxyAuthenticator(Authenticator.NONE)
            .followRedirects(false)
            .followSslRedirects(false)
            .retryOnConnectionFailure(true)
            .connectTimeout(CONNECT_TIMEOUT_MS, TimeUnit.MILLISECONDS)
            .readTimeout(READ_TIMEOUT_MS, TimeUnit.MILLISECONDS);
    }

    private static ScheduledThreadPoolExecutor connectionDeadlines() {
        ScheduledThreadPoolExecutor deadlines = new ScheduledThreadPoolExecutor(1, task -> {
            Thread thread = new Thread(task, "fitness-update-connect");
            thread.setDaemon(true);
            return thread;
        });
        deadlines.setRemoveOnCancelPolicy(true);
        return deadlines;
    }

    static OkHttpClient client(Network network) {
        return clientBuilder()
            .socketFactory(network.getSocketFactory())
            .dns(host -> Arrays.asList(network.getAllByName(host)))
            .build();
    }

    HttpUrl locate(String sha256, UpdateDownload.Cancellation cancellation) {
        Request lookup = new Request.Builder().url(UpdateTransport.BASE + "/mirrors/" + sha256)
            .header("Accept", "application/json")
            .header("Accept-Encoding", "identity")
            .build();
        Call call = client.newCall(lookup);
        call.timeout().timeout(LOOKUP_TIMEOUT_MS, TimeUnit.MILLISECONDS);
        try (Response response = execute(call, cancellation, 0)) {
            if (response.code() != HttpURLConnection.HTTP_OK || response.body().contentLength() > LOOKUP_MAX_BYTES) {
                return null;
            }
            byte[] bytes = UpdateArchive.readBounded(response.body().byteStream(), LOOKUP_MAX_BYTES);
            String json = StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(bytes)).toString();
            JSONTokener tokens = new JSONTokener(json);
            if (tokens.nextClean() != '{' || tokens.nextClean() != '"' || !"url".equals(tokens.nextString('"'))
                || tokens.nextClean() != ':' || tokens.nextClean() != '"') {
                return null;
            }
            String url = tokens.nextString('"');
            return tokens.nextClean() == '}' && tokens.nextClean() == 0 ? httpsUrl(url, null) : null;
        } catch (IOException | JSONException e) {
            return null;
        } finally {
            if (cancellation != null) cancellation.release(call);
        }
    }

    UpdateDownload.PartFactory parts(HttpUrl url, boolean allowRedirects, UpdateTransport.NetworkCheck checkNetwork,
                                        BooleanSupplier canceled, LongSupplier clock,
                                        UpdateDownload.Cancellation cancellation) {
        return parts(url, null, allowRedirects, checkNetwork, canceled, clock, cancellation, null);
    }

    UpdateDownload.PartFactory artifact(ColdRecovery recovery, Hint hint, UpdateTransport.NetworkCheck checkNetwork,
                                        BooleanSupplier canceled, LongSupplier clock,
                                        UpdateDownload.Cancellation cancellation) {
        if (hint == null) {
            HttpUrl located = locate(recovery.digest, cancellation);
            return located == null ? null : parts(located, true, checkNetwork, canceled, clock, cancellation);
        }
        if (hint.permanent == null) return null;
        ColdRecovery cold = hint.direct == null && GITHUB_RELEASE.matcher(hint.permanent.toString()).matches() ? recovery : null;
        HttpUrl direct = cold == null ? hint.direct : cold.direct;
        return parts(direct == null ? hint.permanent : direct, hint.permanent, true, checkNetwork, canceled, clock, cancellation, cold);
    }

    private UpdateDownload.PartFactory parts(HttpUrl url, HttpUrl permanent, boolean allowRedirects,
                                             UpdateTransport.NetworkCheck checkNetwork, BooleanSupplier canceled,
                                             LongSupplier clock, UpdateDownload.Cancellation cancellation, ColdRecovery cold) {
        return new UpdateDownload.PartFactory() {
            private HttpUrl current = url;
            private HttpUrl failedDirect;

            @Override
            public UpdateTransport.PartResponse open(String range, long previewTimeoutMs) throws IOException {
                boolean preview = previewTimeoutMs > 0;
                long now = clock.getAsLong();
                long headersTimeout = allowRedirects ? MIRROR_HEADERS_TIMEOUT_MS : ORIGIN_HEADERS_TIMEOUT_MS;
                long deadline = now + (preview ? previewTimeoutMs : headersTimeout);
                if (permanent != null && !permanent.equals(current)) {
                    try {
                        return openPath(range, preview, Math.min(deadline, now + DIRECT_HEADERS_TIMEOUT_MS), true);
                    } catch (UpdateTransport.OfflineException | UpdateTransport.MeteredNetworkException
                             | UpdateTransport.NetworkChangedException unavailable) {
                        throw unavailable;
                    } catch (IOException ignored) {
                        // A fresh redirect from the permanent asset may recover an expired or unreachable CDN URL.
                        failedDirect = current;
                        if (cold != null && current.equals(cold.direct)) cold.direct = null;
                        current = permanent;
                    }
                }
                return openPath(range, preview, deadline, false);
            }

            private UpdateTransport.PartResponse openPath(String range, boolean preview, long deadline,
                                                          boolean usingDirect) throws IOException {
                HttpUrl address = current;
                for (int redirects = 0; ; redirects++) {
                    UpdateTransport.requireNotCanceled(canceled);
                    checkNetwork.run();
                    long remaining = deadline - clock.getAsLong();
                    if (remaining <= 0) throw new IOException("Update connection timed out");
                    Request.Builder request = new Request.Builder().url(address)
                        .header("Accept-Encoding", "identity");
                    if (range != null) request.header("Range", range);
                    Call call = client.newCall(request.build());
                    if (preview) call.timeout().timeout(remaining, TimeUnit.MILLISECONDS);
                    Response response;
                    try {
                        response = execute(call, cancellation, preview ? 0 : remaining);
                    } catch (IOException failed) {
                        if (cold == null || cold.attempted || preview || redirects != 0 || !address.equals(permanent)) throw failed;
                        return recoverDirect(range, failed);
                    }
                    if (!allowRedirects || !redirect(response.code())) {
                        MirrorResponse part = new MirrorResponse(response, call, cancellation);
                        if (usingDirect) {
                            try {
                                if (part.status() != HttpURLConnection.HTTP_OK && part.status() != HttpURLConnection.HTTP_PARTIAL) {
                                    throw new IOException("CDN did not return the update artifact");
                                }
                                part.requireBinary();
                            } catch (IOException failed) {
                                part.abort();
                                part.close();
                                throw failed;
                            }
                        }
                        current = address;
                        return part;
                    }

                    try (response) {
                        List<String> locations = response.headers("Location");
                        HttpUrl next = locations.size() == 1 ? httpsUrl(locations.get(0), address) : null;
                        if (redirects >= MAX_REDIRECTS || next == null) {
                            throw new IOException("Invalid update mirror redirect");
                        }
                        address = next;
                    } finally {
                        if (cancellation != null) cancellation.release(call);
                    }
                }
            }

            private UpdateTransport.PartResponse recoverDirect(String range, IOException failure) throws IOException {
                UpdateTransport.requireNotCanceled(canceled);
                checkNetwork.run();
                cold.attempted = true;
                HttpUrl direct = locate(cold.digest, cancellation);
                UpdateTransport.requireNotCanceled(canceled);
                checkNetwork.run();
                if (direct == null || direct.equals(failedDirect) || !GITHUB_ASSETS_HOST.equals(direct.host()) || direct.port() != 443
                    || "/".equals(direct.encodedPath()) || direct.encodedQuery() == null || direct.encodedQuery().isEmpty()) {
                    throw failure;
                }
                current = direct;
                try {
                    UpdateTransport.PartResponse response = openPath(range, false, clock.getAsLong() + DIRECT_HEADERS_TIMEOUT_MS, true);
                    cold.direct = direct;
                    return response;
                } catch (IOException failed) {
                    current = permanent;
                    throw failed;
                }
            }
        };
    }

    private static Response execute(Call call, UpdateDownload.Cancellation cancellation, long connectBudgetMs) throws IOException {
        if (cancellation != null) cancellation.track(call);
        ScheduledFuture<?> deadline = connectBudgetMs > 0
            ? CONNECTION_DEADLINES.schedule(call::cancel, connectBudgetMs, TimeUnit.MILLISECONDS) : null;
        try {
            return call.execute();
        } catch (IOException | RuntimeException error) {
            if (cancellation != null) cancellation.release(call);
            throw error;
        } finally {
            // The time limit covers connection attempts and response headers. Payload reads have an idle timeout.
            if (deadline != null) deadline.cancel(false);
        }
    }

    private static boolean redirect(int status) {
        return status == 301 || status == 302 || status == 303 || status == 307 || status == 308;
    }

    private static HttpUrl httpsUrl(String value, HttpUrl base) {
        if (value == null || value.isEmpty() || value.length() > MAX_URL_CHARS) return null;
        try {
            URI uri = new URI(value);
            if (uri.getRawUserInfo() != null || uri.getRawFragment() != null || uri.getPort() == 0 || uri.getPort() > 65535
                || ((uri.isAbsolute() || uri.getRawAuthority() != null) && uri.getHost() == null)) {
                return null;
            }
            HttpUrl url = base == null ? HttpUrl.parse(value) : base.resolve(value);
            return url != null && url.isHttps() && url.toString().length() <= MAX_URL_CHARS ? url : null;
        } catch (URISyntaxException e) {
            return null;
        }
    }

    private record MirrorResponse(Response response, Call call,
                                  UpdateDownload.Cancellation cancellation) implements UpdateTransport.PartResponse {
        @Override public int status() { return response.code(); }
        @Override public long length() { return response.body().contentLength(); }
        @Override public String header(String name) { return response.header(name); }

        @Override
        public InputStream body() throws IOException {
            requireBinary();
            return response.body().byteStream();
        }

        void requireBinary() throws IOException {
            String encoding = response.header("Content-Encoding");
            if (encoding != null && !"identity".equalsIgnoreCase(encoding)) {
                throw new IOException("Update mirror returned an encoded artifact");
            }
            MediaType type = response.body().contentType();
            if (type != null && ("html".equals(type.subtype()) || "json".equals(type.subtype()))) {
                throw new IOException("Update mirror did not return a binary artifact");
            }
        }

        @Override public void abort() { call.cancel(); }

        @Override public void close() {
            try {
                response.close();
            } finally {
                if (cancellation != null) cancellation.release(call);
            }
        }
    }
}
