package app.fitnesscoach.mobile.updates;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.InterruptedIOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.Proxy;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.concurrent.FutureTask;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BooleanSupplier;
import java.util.function.IntConsumer;
import okhttp3.Authenticator;
import okhttp3.Call;
import okhttp3.CookieJar;
import okhttp3.EventListener;
import okhttp3.HttpUrl;
import okhttp3.Interceptor;
import okhttp3.MediaType;
import okhttp3.OkHttpClient;
import okhttp3.Protocol;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;
import okio.Buffer;
import okio.BufferedSource;
import org.junit.Rule;
import org.junit.Test;
import org.junit.rules.TemporaryFolder;

public class UpdateMirrorTest {
    private static final String OBJECT = "https://storage.example/releases/release.apk?token=temporary";
    private static final String GITHUB = "https://github.com/example/fitness/releases/download/daily/release.apk";
    private static final String CDN = "https://release-assets.githubusercontent.com/asset.apk?token=temporary";

    @Rule public TemporaryFolder temporary = new TemporaryFolder();

    @Test
    public void downloadsBothArtifactTypesWithOneMirrorRequestAndReportsVerifiedCompletion() throws Exception {
        for (String extension : List.of(".apk", ".zip")) {
            String url = OBJECT.replace(".apk", extension);
            Transfer transfer = transfer(extension, chain -> lookup(chain, url),
                chain -> response(chain, 200).body(binary(Transfer.CONTENT)).build());

            transfer.download();

            assertEquals(2, transfer.requests.size());
            assertEquals(url, transfer.requests.get(1).url().toString());
            assertEquals("bytes=0-799999", transfer.requests.get(1).header("Range"));
            assertTrue(transfer.originRanges.isEmpty());
            assertEquals(Integer.valueOf(100), transfer.progress.getLast());
        }
    }

    @Test
    public void followsGithubRedirectsAndReusesTheFinalUrlForTheNextRange() throws Exception {
        List<Request> requests = new ArrayList<>();
        List<Interceptor> replies = List.of(
            chain -> response(chain, 302).header("Location", "/example/fitness/releases/download/daily2/release.apk").build(),
            chain -> response(chain, 302).header("Location", CDN).build(),
            chain -> response(chain, 206).body(binary(new byte[] {1})).build(),
            chain -> response(chain, 206).body(binary(new byte[] {2})).build());
        UpdateMirror mirror = new UpdateMirror(UpdateMirror.clientBuilder().addInterceptor(chain -> {
            int index = requests.size();
            requests.add(chain.request());
            return replies.get(index).intercept(chain);
        }).build());
        UpdateDownload.PartFactory parts = mirror.parts(HttpUrl.get(GITHUB), true, () -> {}, () -> false, () -> 0, null);
        try (UpdateTransport.PartResponse first = parts.open("bytes=0-0", 0)) {
            assertEquals(1, first.body().read());
        }
        try (UpdateTransport.PartResponse next = parts.open("bytes=1-1", 0)) {
            assertEquals(2, next.body().read());
        }
        assertEquals(List.of(GITHUB, GITHUB.replace("/daily/", "/daily2/"), CDN, CDN),
            requests.stream().map(request -> request.url().toString()).toList());
        assertEquals("bytes=1-1", requests.getLast().header("Range"));
    }

    @Test
    public void refreshesAnExpiredHintOnThePermanentMirrorAndKeepsTheRange() throws Exception {
        String renewed = CDN.replace("temporary", "renewed");
        List<Request> requests = new ArrayList<>();
        List<Interceptor> replies = List.of(
            chain -> response(chain, 403).build(),
            chain -> response(chain, 302).header("Location", renewed).build(),
            chain -> response(chain, 206).body(binary(new byte[] {1})).build(),
            chain -> response(chain, 206).body(binary(new byte[] {2})).build());
        UpdateMirror mirror = new UpdateMirror(UpdateMirror.clientBuilder().addInterceptor(chain -> {
            requests.add(chain.request());
            return replies.get(requests.size() - 1).intercept(chain);
        }).build());
        UpdateDownload.PartFactory parts = mirror.artifact(new UpdateMirror.ColdRecovery("digest"), UpdateMirror.Hint.parse(GITHUB, CDN),
            () -> {}, () -> false, () -> 0, new UpdateDownload.Cancellation());

        try (UpdateTransport.PartResponse first = parts.open("bytes=17-17", 0)) {
            assertEquals(1, first.body().read());
        }
        try (UpdateTransport.PartResponse next = parts.open("bytes=18-18", 0)) {
            assertEquals(2, next.body().read());
        }
        assertEquals(List.of(CDN, GITHUB, renewed, renewed), requests.stream().map(request -> request.url().toString()).toList());
        assertEquals(List.of("bytes=17-17", "bytes=17-17", "bytes=17-17", "bytes=18-18"),
            requests.stream().map(request -> request.header("Range")).toList());
    }

    @Test
    public void usesThePermanentHintWhenTheCdnFailsOrReturnsAnErrorPage() throws Exception {
        List<Interceptor> errors = List.of(
            chain -> { throw new IOException("CDN connection failed"); },
            chain -> response(chain, 404).build(),
            chain -> response(chain, 200).header("Content-Encoding", "gzip").build(),
            chain -> response(chain, 200).body(ResponseBody.create("Expired", MediaType.get("text/html"))).build());
        for (Interceptor error : errors) {
            List<HttpUrl> visited = new ArrayList<>();
            UpdateMirror mirror = new UpdateMirror(UpdateMirror.clientBuilder().addInterceptor(chain -> {
                HttpUrl url = chain.request().url();
                visited.add(url);
                if (url.equals(HttpUrl.get(CDN))) return error.intercept(chain);
                return response(chain, 200).body(binary(new byte[] {7})).build();
            }).build());
            UpdateDownload.PartFactory parts = mirror.artifact(new UpdateMirror.ColdRecovery("digest"), UpdateMirror.Hint.parse(GITHUB, CDN),
                () -> {}, () -> false, () -> 0, null);

            try (UpdateTransport.PartResponse first = parts.open(null, 0)) {
                assertEquals(7, first.body().read());
            }
            assertEquals(List.of(HttpUrl.get(CDN), HttpUrl.get(GITHUB)), visited);
        }
    }

    @Test
    public void suppressesDiscoveryAndDoesNotUseCdnWithoutAValidPermanentHint() {
        UpdateMirror mirror = new UpdateMirror(UpdateMirror.clientBuilder().addInterceptor(chain -> {
            throw new AssertionError("Disabled mirror attempted a request");
        }).build());
        List<String> rejected = List.of("", CDN, GITHUB + "?", GITHUB + "#fragment", GITHUB.replace("https:", "http:"),
            GITHUB.replace("github.com", "user:password@github.com"), GITHUB + "z".repeat(UpdateMirror.MAX_URL_CHARS));
        UpdateMirror.ColdRecovery recovery = new UpdateMirror.ColdRecovery("digest");
        for (String url : rejected) {
            assertNull(mirror.artifact(recovery, UpdateMirror.Hint.parse(url, CDN), () -> {}, () -> false, () -> 0, null));
        }
        assertNull(mirror.artifact(recovery, UpdateMirror.Hint.DISABLED, () -> {}, () -> false, () -> 0, null));
    }

    @Test
    public void excludesUnsafeDirectUrlsAndSkipsPermanentFallbackAfterCancellation() throws Exception {
        List<HttpUrl> visited = new ArrayList<>();
        UpdateDownload.Cancellation cancellation = new UpdateDownload.Cancellation();
        UpdateMirror mirror = new UpdateMirror(UpdateMirror.clientBuilder().addInterceptor(chain -> {
            HttpUrl url = chain.request().url();
            visited.add(url);
            if (url.equals(HttpUrl.get(CDN))) {
                cancellation.cancel();
                throw new IOException("CDN canceled");
            }
            return response(chain, 200).body(binary(new byte[] {7})).build();
        }).build());
        UpdateMirror.ColdRecovery recovery = new UpdateMirror.ColdRecovery("digest");
        UpdateDownload.PartFactory safe = mirror.artifact(recovery, UpdateMirror.Hint.parse(GITHUB, "//storage.example/asset"),
            () -> {}, cancellation::canceled, () -> 0, cancellation);
        try (UpdateTransport.PartResponse first = safe.open(null, 0)) {
            assertEquals(7, first.body().read());
        }

        UpdateDownload.PartFactory canceled = mirror.artifact(recovery, UpdateMirror.Hint.parse(GITHUB, CDN),
            () -> {}, cancellation::canceled, () -> 0, cancellation);
        assertThrows(InterruptedIOException.class, () -> canceled.open(null, 0));
        assertEquals(List.of(HttpUrl.get(GITHUB), HttpUrl.get(CDN)), visited);
    }

    @Test
    public void budgetsForSlowLegacyDiscoveryAndCancelsItsCall() {
        UpdateDownload.Cancellation cancellation = new UpdateDownload.Cancellation();
        AtomicBoolean discovered = new AtomicBoolean();
        UpdateMirror mirror = new UpdateMirror(UpdateMirror.clientBuilder().addInterceptor(chain -> {
            assertEquals(UpdateTransport.BASE + "/mirrors/digest", chain.request().url().toString());
            assertTrue(chain.connectTimeoutMillis() >= 19_000);
            assertTrue(chain.call().timeout().timeoutNanos() >= TimeUnit.SECONDS.toNanos(19));
            discovered.set(true);
            cancellation.cancel();
            assertTrue(chain.call().isCanceled());
            throw new InterruptedIOException("Discovery canceled");
        }).build());
        assertNull(mirror.artifact(new UpdateMirror.ColdRecovery("digest"), null, () -> {}, cancellation::canceled, () -> 0, cancellation));
        assertTrue(discovered.get());
    }

    @Test
    public void reopensTheSameNonzeroRangeThroughOneColdGithubRecovery() throws Exception {
        String discovery = UpdateTransport.BASE + "/mirrors/digest";
        List<Request> requests = new ArrayList<>();
        UpdateMirror mirror = new UpdateMirror(UpdateMirror.clientBuilder().addInterceptor(chain -> {
            Request request = chain.request();
            requests.add(request);
            String url = request.url().toString();
            if (url.equals(GITHUB)) throw new SocketTimeoutException("Permanent host unavailable");
            if (url.equals(discovery)) return lookup(chain, CDN);
            assertEquals(CDN, url);
            return response(chain, 206).body(binary(new byte[] {7})).build();
        }).build());
        UpdateMirror.ColdRecovery recovery = new UpdateMirror.ColdRecovery("digest");
        UpdateMirror.Hint cached = UpdateMirror.Hint.parse(GITHUB, null);
        for (String range : List.of("bytes=100000-799999", "bytes=120000-799999")) {
            UpdateDownload.PartFactory parts = mirror.artifact(recovery, cached, () -> {}, () -> false, () -> 0, null);
            try (UpdateTransport.PartResponse response = parts.open(range, 0)) {
                assertEquals(7, response.body().read());
            }
        }
        assertEquals(List.of(GITHUB, discovery, CDN, CDN), requests.stream().map(request -> request.url().toString()).toList());
        assertEquals("bytes=100000-799999", requests.get(0).header("Range"));
        assertNull(requests.get(1).header("Range"));
        assertEquals("bytes=100000-799999", requests.get(2).header("Range"));
        assertEquals("bytes=120000-799999", requests.get(3).header("Range"));
    }

    @Test
    public void doesNotRetryThePermanentUrlOrAnUnrelatedLookupResult() {
        String discovery = UpdateTransport.BASE + "/mirrors/digest";
        for (String result : List.of(GITHUB, OBJECT, CDN.split("\\?")[0], CDN.replace(".com/", ".com:444/"))) {
            List<String> visited = new ArrayList<>();
            UpdateMirror mirror = new UpdateMirror(UpdateMirror.clientBuilder().addInterceptor(chain -> {
                String url = chain.request().url().toString();
                visited.add(url);
                if (url.equals(discovery)) return lookup(chain, result);
                if (url.equals(GITHUB)) throw new SocketTimeoutException("Permanent host unavailable");
                throw new AssertionError("Unexpected lookup result was used");
            }).build());
            UpdateMirror.ColdRecovery recovery = new UpdateMirror.ColdRecovery("digest");
            for (int attempt = 0; attempt < 2; attempt++) {
                UpdateDownload.PartFactory parts = mirror.artifact(recovery, UpdateMirror.Hint.parse(GITHUB, null),
                    () -> {}, () -> false, () -> 0, null);
                assertThrows(SocketTimeoutException.class, () -> parts.open("bytes=10-20", 0));
            }
            assertEquals(List.of(GITHUB, discovery, GITHUB), visited);
        }
    }

    @Test
    public void omitsColdLookupForAHealthyGithubPermanentOrAnotherMirrorHost() throws Exception {
        String otherMirror = "https://releases.example/12/program.apk";
        List<String> visited = new ArrayList<>();
        UpdateMirror mirror = new UpdateMirror(UpdateMirror.clientBuilder().addInterceptor(chain -> {
            String url = chain.request().url().toString();
            visited.add(url);
            if (url.equals(GITHUB)) return response(chain, 302).header("Location", CDN).build();
            if (url.equals(CDN)) return response(chain, 206).body(binary(new byte[] {7})).build();
            if (url.equals(otherMirror)) throw new SocketTimeoutException("Permanent host unavailable");
            throw new AssertionError("Unexpected discovery call");
        }).build());
        UpdateMirror.ColdRecovery github = new UpdateMirror.ColdRecovery("digest");
        UpdateDownload.PartFactory healthy = mirror.artifact(github, UpdateMirror.Hint.parse(GITHUB, null),
            () -> {}, () -> false, () -> 0, null);
        try (UpdateTransport.PartResponse response = healthy.open("bytes=10-20", 0)) {
            assertEquals(7, response.body().read());
        }
        UpdateMirror.ColdRecovery other = new UpdateMirror.ColdRecovery("digest");
        UpdateDownload.PartFactory unavailable = mirror.artifact(other, UpdateMirror.Hint.parse(otherMirror, null),
            () -> {}, () -> false, () -> 0, null);
        assertThrows(SocketTimeoutException.class, () -> unavailable.open("bytes=10-20", 0));
        assertEquals(List.of(GITHUB, CDN, otherMirror), visited);
    }

    @Test
    public void doesNotRepeatAFailedCdnThatWasAlreadyLearnedFromGithub() throws Exception {
        String discovery = UpdateTransport.BASE + "/mirrors/digest";
        List<Request> visited = new ArrayList<>();
        UpdateMirror mirror = new UpdateMirror(UpdateMirror.clientBuilder().addInterceptor(chain -> {
            int index = visited.size();
            visited.add(chain.request());
            return switch (index) {
                case 0 -> response(chain, 302).header("Location", CDN).build();
                case 1 -> response(chain, 206).body(binary(new byte[] {7})).build();
                case 2 -> response(chain, 403).build();
                case 3 -> throw new SocketTimeoutException("Permanent host unavailable");
                case 4 -> lookup(chain, CDN);
                default -> throw new AssertionError("Reused the failed CDN URL");
            };
        }).build());
        UpdateDownload.PartFactory parts = mirror.artifact(new UpdateMirror.ColdRecovery("digest"),
            UpdateMirror.Hint.parse(GITHUB, null), () -> {}, () -> false, () -> 0, null);
        try (UpdateTransport.PartResponse response = parts.open("bytes=10-20", 0)) {
            assertEquals(7, response.body().read());
        }
        assertThrows(SocketTimeoutException.class, () -> parts.open("bytes=21-31", 0));
        assertEquals(List.of(GITHUB, CDN, CDN, GITHUB, discovery),
            visited.stream().map(request -> request.url().toString()).toList());
    }

    @Test
    public void usesOriginalZipWhenLookupIsUnavailableOrInvalid() throws Exception {
        List<Interceptor> replies = List.of(
            chain -> response(chain, 204).build(),
            chain -> response(chain, 404).build(),
            chain -> response(chain, 503).build(),
            chain -> { throw new IOException("lookup unavailable"); },
            chain -> response(chain, 302).header("Location", OBJECT).build(),
            chain -> lookup(chain, "http://storage.example/release.zip"),
            chain -> lookup(chain, "https://user:secret@storage.example/release.zip"),
            chain -> lookup(chain, "https://storage.example:0/release.zip"),
            chain -> response(chain, 200).body(ResponseBody.create("{\"url\":2}", null)).build(),
            chain -> response(chain, 200).body(ResponseBody.create("{\"url\":", null)).build(),
            chain -> response(chain, 200).body(ResponseBody.create("{\"url\":\"" + OBJECT + "\"} garbage", null)).build(),
            chain -> response(chain, 200).body(ResponseBody.create(" ".repeat(12 * 1024 + 1), null)).build());
        for (Interceptor reply : replies) {
            Transfer transfer = transfer(".zip", reply);
            transfer.download();
            assertEquals(1, transfer.requests.size());
            assertEquals(List.of("bytes=0-799999"), transfer.originRanges);
        }
    }

    @Test
    public void fallsBackImmediatelyForMirrorErrorsAndUnsafeRedirects() throws Exception {
        List<Interceptor> replies = List.of(
            chain -> response(chain, 429).build(),
            chain -> response(chain, 503).build(),
            chain -> { throw new IOException("mirror unavailable"); },
            chain -> response(chain, 302).header("Location", "http://storage.example/release.apk").build(),
            chain -> response(chain, 302).header("Location", "https://user:secret@storage.example/release.apk").build(),
            chain -> response(chain, 302).header("Location", OBJECT).addHeader("Location", CDN).build(),
            chain -> response(chain, 200).header("Content-Encoding", "gzip").body(binary(Transfer.CONTENT)).build(),
            chain -> response(chain, 200).body(ResponseBody.create(Transfer.CONTENT, MediaType.get("text/html"))).build());
        for (Interceptor reply : replies) {
            Transfer transfer = transfer(".apk", chain -> lookup(chain, GITHUB), reply);
            transfer.download();
            assertEquals(2, transfer.requests.size());
            assertEquals(List.of("bytes=0-799999"), transfer.originRanges);
        }
    }

    @Test
    public void capsTheMirrorRedirectChain() throws Exception {
        Interceptor redirect = chain -> response(chain, 302).header("Location", "/next").build();
        Transfer transfer = transfer(".apk", chain -> lookup(chain, GITHUB),
            redirect, redirect, redirect, redirect, redirect, redirect);

        transfer.download();

        assertEquals(7, transfer.requests.size());
        assertEquals(List.of("bytes=0-799999"), transfer.originRanges);
    }

    @Test
    public void replacesWrongLengthAndWrongDigestMirrorZipsWithVerifiedOriginBytes() throws Exception {
        byte[] wrongDigest = Transfer.CONTENT.clone();
        wrongDigest[1234] ^= 1;
        for (byte[] invalid : List.of(Arrays.copyOf(wrongDigest, 5_000), wrongDigest)) {
            Transfer transfer = transfer(".zip", chain -> lookup(chain, OBJECT),
                chain -> response(chain, 200).body(binary(invalid)).build());

            transfer.download();

            assertEquals(List.of("bytes=0-799999"), transfer.originRanges);
            assertEquals(Integer.valueOf(100), transfer.progress.getLast());
        }
    }

    @Test
    public void fallsBackFromTruncatedMirrorToTheOriginAtTheRetainedBoundary() throws Exception {
        int received = 110_000;
        int start = received - UpdateDownload.APK_RESUME_OVERLAP_BYTES;
        Transfer transfer = transfer(".apk", chain -> lookup(chain, OBJECT),
            chain -> response(chain, 200).body(truncated(received)).build());

        transfer.download((range, timeout) -> {
            assertEquals("bytes=" + start + "-799999", range);
            return new UpdateTransport.PartResponse() {
                @Override public int status() { return 206; }
                @Override public long length() { return Transfer.CONTENT.length - start; }
                @Override public String header(String name) {
                    return name.equals("Content-Range") ? "bytes " + start + "-799999/800000" : null;
                }
                @Override public InputStream body() {
                    return new ByteArrayInputStream(Transfer.CONTENT, start, Transfer.CONTENT.length - start);
                }
                @Override public void close() {}
            };
        }, () -> false, transfer.progress::add);

        assertEquals(2, transfer.requests.size());
        assertArrayEquals(Transfer.CONTENT, Files.readAllBytes(transfer.file.toPath()));
    }

    @Test
    public void retainsPartialFilesOnCancellationAndWhenBothSourcesFail() throws Exception {
        Transfer canceled = transfer(".apk", chain -> lookup(chain, OBJECT),
            chain -> response(chain, 200).body(binary(Transfer.CONTENT)).build());
        AtomicBoolean stopped = new AtomicBoolean();
        assertThrows(InterruptedIOException.class, () -> canceled.download((range, timeout) -> {
            throw new AssertionError("Cancellation requested before fallback");
        }, stopped::get, percent -> { if (percent > 0) stopped.set(true); }));
        assertTrue(canceled.file.length() > 0 && canceled.file.length() < Transfer.CONTENT.length);

        Transfer failed = transfer(".apk", chain -> lookup(chain, OBJECT),
            chain -> response(chain, 200).body(truncated(10_000)).build(),
            chain -> { throw new IOException("mirror unavailable"); });
        assertThrows(IOException.class, () -> failed.download((range, timeout) -> {
            throw new IOException("origin unavailable");
        }, () -> false, failed.progress::add));
        assertEquals(10_000, failed.file.length());
    }

    @Test
    public void mirrorClientDisablesCookiesAuthenticationAndAutomaticRedirects() {
        OkHttpClient client = UpdateMirror.clientBuilder().build();
        assertSame(CookieJar.NO_COOKIES, client.cookieJar());
        assertSame(Authenticator.NONE, client.authenticator());
        assertSame(Authenticator.NONE, client.proxyAuthenticator());
        assertFalse(client.followRedirects());
        assertFalse(client.followSslRedirects());
    }

    @Test
    public void retriesAnUnreachableDnsAddressAndPreservesTheRangeOnTheNextAddress() throws Exception {
        InetAddress unreachable = InetAddress.getByName("127.0.0.2");
        InetAddress reachable = InetAddress.getByName("127.0.0.1");
        List<InetAddress> attempted = new ArrayList<>();
        try (ServerSocket server = new ServerSocket(0, 1, reachable)) {
            server.setSoTimeout(4_000);
            FutureTask<List<String>> request = new FutureTask<>(() -> {
                try (Socket connection = server.accept()) {
                    connection.setSoTimeout(4_000);
                    BufferedReader reader = new BufferedReader(
                        new InputStreamReader(connection.getInputStream(), StandardCharsets.US_ASCII));
                    List<String> headers = new ArrayList<>();
                    String line;
                    while ((line = reader.readLine()) != null && !line.isEmpty()) headers.add(line);
                    connection.getOutputStream().write((
                        "HTTP/1.1 206 Partial Content\r\nContent-Length: 3\r\nContent-Range: bytes 2-4/5\r\n"
                            + "Connection: close\r\n\r\nzip").getBytes(StandardCharsets.US_ASCII));
                    return headers;
                }
            });
            new Thread(request, "update-mirror-test-peer").start();
            OkHttpClient client = UpdateMirror.clientBuilder().proxy(Proxy.NO_PROXY)
                .dns(host -> List.of(unreachable, reachable))
                .eventListener(new EventListener() {
                    @Override public void connectStart(Call call, InetSocketAddress address, Proxy proxy) {
                        attempted.add(address.getAddress());
                    }
                }).build();
            HttpUrl url = HttpUrl.get("http://updates.invalid:" + server.getLocalPort() + "/artifact");
            UpdateDownload.PartFactory parts = new UpdateMirror(client).parts(url, true, () -> {}, () -> false, () -> 0, null);

            try (UpdateTransport.PartResponse response = parts.open("bytes=2-4", 0)) {
                assertEquals(206, response.status());
                assertArrayEquals(new byte[] {'z', 'i', 'p'}, response.body().readAllBytes());
            }

            assertEquals(List.of(unreachable, reachable), attempted);
            assertTrue(request.get(4, TimeUnit.SECONDS).contains("Range: bytes=2-4"));
        }
    }

    private Transfer transfer(String extension, Interceptor... replies) throws IOException {
        return new Transfer(temporary.newFile(), extension, List.of(replies));
    }

    private static Response lookup(Interceptor.Chain chain, String url) {
        return response(chain, 200).body(ResponseBody.create("{\"url\":\"" + url + "\"}", MediaType.get("application/json"))).build();
    }

    private static Response.Builder response(Interceptor.Chain chain, int status) {
        return new Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1)
            .code(status).message("test response").body(ResponseBody.create(new byte[0], null));
    }

    private static ResponseBody binary(byte[] contents) {
        return ResponseBody.create(contents, MediaType.get("application/octet-stream"));
    }

    private static ResponseBody truncated(int available) {
        return truncated(available, Transfer.CONTENT.length);
    }

    private static ResponseBody truncated(int available, long length) {
        return new ResponseBody() {
            private final Buffer source = new Buffer().write(Transfer.CONTENT, 0, available);
            @Override public MediaType contentType() { return MediaType.get("application/octet-stream"); }
            @Override public long contentLength() { return length; }
            @Override public BufferedSource source() { return source; }
        };
    }

    private static final class Transfer {
        private static final byte[] CONTENT = new byte[800_000];
        static {
            for (int i = 0; i < CONTENT.length; i++) CONTENT[i] = (byte) (i % 251);
        }

        final File file;
        final List<Request> requests = new ArrayList<>();
        final List<String> originRanges = new ArrayList<>();
        final List<Integer> progress = new ArrayList<>();
        final String digest;
        final int overlap;
        final UpdateMirror mirror;

        Transfer(File file, String extension, List<Interceptor> replies) {
            this.file = file;
            digest = UpdateArchive.hex(UpdateArchive.sha256().digest(CONTENT));
            overlap = extension.equals(".apk") ? UpdateDownload.APK_RESUME_OVERLAP_BYTES : 0;
            mirror = new UpdateMirror(UpdateMirror.clientBuilder().addInterceptor(chain -> {
                Request request = chain.request();
                assertNull(request.header("Authorization"));
                assertNull(request.header("Cookie"));
                assertEquals("GET", request.method());
                assertEquals("identity", request.header("Accept-Encoding"));
                int index = requests.size();
                requests.add(request);
                if (index == 0) {
                    assertEquals(UpdateTransport.BASE + "/mirrors/" + digest, request.url().toString());
                    assertNull(request.header("Range"));
                }
                assertTrue("Unexpected mirror connection", index < replies.size());
                return replies.get(index).intercept(chain);
            }).build());
        }

        void download() throws IOException {
            download((range, timeout) -> {
                originRanges.add(range);
                return new UpdateTransport.PartResponse() {
                    @Override public int status() { return 200; }
                    @Override public long length() { return CONTENT.length; }
                    @Override public String header(String name) { return null; }
                    @Override public InputStream body() { return new ByteArrayInputStream(CONTENT); }
                    @Override public void close() {}
                };
            }, () -> false, progress::add);
            assertArrayEquals(CONTENT, Files.readAllBytes(file.toPath()));
        }

        void download(UpdateDownload.PartFactory origin, BooleanSupplier canceled, IntConsumer report) throws IOException {
            new UpdateDownload(originOnly -> {
                HttpUrl url = originOnly ? null : mirror.locate(digest, null);
                return new UpdateDownload.Routes(() -> {}, origin,
                    url == null ? null : mirror.parts(url, true, () -> {}, canceled, () -> 0, null), false);
            }, file, CONTENT.length, digest, canceled, progress -> report.accept(progress.percentage()), () -> 0,
                ignored -> {}, overlap).download();
        }
    }
}
