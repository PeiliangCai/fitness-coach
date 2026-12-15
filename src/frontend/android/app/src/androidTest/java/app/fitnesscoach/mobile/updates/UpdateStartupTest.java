package app.fitnesscoach.mobile.updates;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertThrows;
import static org.junit.Assert.assertTrue;

import android.content.Context;
import android.content.ContextWrapper;
import android.net.Network;
import android.util.Base64;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import app.fitnesscoach.mobile.BuildConfig;
import com.getcapacitor.JSObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.util.Collections;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.Consumer;
import java.util.function.Predicate;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;
import org.json.JSONObject;
import org.junit.After;
import org.junit.Before;
import org.junit.BeforeClass;
import org.junit.Test;
import org.junit.runner.RunWith;

@RunWith(AndroidJUnit4.class)
public class UpdateStartupTest {
    private static final int NATIVE_VERSION = 2;
    private static KeyPair signingKey;
    private File root;

    private record Release(UpdateManifest.Signed signed, byte[] archive, String page) {}

    @BeforeClass
    public static void createSigningKey() throws GeneralSecurityException {
        KeyPairGenerator keys = KeyPairGenerator.getInstance("RSA");
        keys.initialize(2048);
        signingKey = keys.generateKeyPair();
    }

    @Before
    public void createPrivateDirectory() {
        Context context = InstrumentationRegistry.getInstrumentation().getTargetContext();
        root = new File(context.getCacheDir(), "update-test-" + UUID.randomUUID());
    }

    @After
    public void removePrivateDirectory() {
        UpdateStore.remove(root);
    }

    @Test
    public void stagesAndAppliesVerifiedPageInTheSameRunningActivity() throws Exception {
        UpdateStore store = openStore();
        UpdateStartup startup = new UpdateStartup(store);
        Object activity = new Object();
        assertNull(startup.openActivity(activity));
        assertFalse(startup.ready(activity, null).restarting());

        Release second = release(2, NATIVE_VERSION);
        assertTrue(stage(store, second, second.archive()));
        assertEquals(1, startup.webVersion());
        assertNull(store.active());

        UpdateStartup.Readiness trial = startup.apply(activity, 2, false, true);
        assertTrue(trial.restarting());
        assertNotNull(trial.navigation().trialToken());
        assertPage(trial.navigation().site(), second.page());
        assertEquals(2, startup.webVersion());
        assertNull(store.active());
        assertNull(startup.apply(activity, 2, false, true).navigation());
        assertTrue(startup.ready(activity, null).restarting());
        assertTrue(startup.ready(activity, "other-document").restarting());
        assertNull(store.active());

        assertFalse(startup.ready(activity, trial.navigation().trialToken()).restarting());
        assertEquals(2, store.active().version());
        assertNull(store.staged());

        UpdateStartup afterConfirmation = new UpdateStartup(openStore());
        Object reopened = new Object();
        assertPage(afterConfirmation.openActivity(reopened), second.page());
        assertFalse(afterConfirmation.ready(reopened, null).restarting());
    }

    @Test
    public void activityRecreatedInSameProcessChecksTrainingAndReadinessAgain() throws Exception {
        UpdateStore store = openStore();
        UpdateStartup startup = new UpdateStartup(store);
        Object first = new Object();
        assertNull(startup.openActivity(first));
        assertFalse(startup.pageCanInstall(first));
        assertFalse(startup.ready(first, null).restarting());
        assertTrue(startup.pageCanInstall(first));
        Release second = release(2, NATIVE_VERSION);
        assertTrue(stage(store, second, second.archive()));
        assertEquals(UpdateStartup.Block.TRAINING, startup.apply(first, 2, true, true).blocked());
        assertEquals(UpdateStartup.Block.BUSY, startup.apply(first, 2, false, false).blocked());

        Object recreated = new Object();
        assertNull(startup.openActivity(recreated));
        assertFalse(startup.pageCanInstall(first));
        assertFalse(startup.pageCanInstall(recreated));
        assertEquals(UpdateStartup.Block.BUSY, startup.apply(recreated, 2, false, true).blocked());
        assertEquals(UpdateStartup.Block.BUSY, startup.apply(first, 2, false, true).blocked());
        assertFalse(startup.ready(recreated, null).restarting());
        assertTrue(startup.pageCanInstall(recreated));
        assertEquals(UpdateStartup.Block.TRAINING, startup.apply(recreated, 2, true, true).blocked());
        assertEquals(UpdateStartup.Block.BUSY, startup.apply(recreated, 2, false, false).blocked());
        assertEquals(1, startup.webVersion());
        assertEquals(2, store.staged().version());

        assertTrue(startup.apply(recreated, 2, false, true).restarting());
        assertFalse(startup.pageCanInstall(recreated));
    }

    @Test
    public void staleApprovalCannotApplyADifferentCandidate() throws Exception {
        UpdateStore store = openStore();
        UpdateStartup startup = new UpdateStartup(store);
        Object activity = new Object();
        startup.openActivity(activity);
        startup.ready(activity, null);
        Release second = release(2, NATIVE_VERSION);
        Release third = release(3, NATIVE_VERSION);
        assertTrue(stage(store, second, second.archive()));
        assertTrue(stage(store, third, third.archive()));

        assertEquals(UpdateStartup.Block.CHANGED, startup.apply(activity, 2, false, true).blocked());
        assertNull(store.active());
        assertPage(startup.apply(activity, 3, false, true).navigation().site(), third.page());
    }

    @Test
    public void builtInVersionFromUpgradedApkSupersedesOldStagedVersion() throws Exception {
        Release second = release(2, NATIVE_VERSION, NATIVE_VERSION + 1);
        assertTrue(stage(openStore(), second, second.archive()));

        UpdateStore packaged = new UpdateStore(root, signingKey.getPublic(), 3, 3);
        UpdateStartup startup = new UpdateStartup(packaged);
        assertNull(startup.openActivity(new Object()));
        assertEquals(3, startup.webVersion());
        assertNull(packaged.staged());
        assertFalse(packaged.accepts(release(3, 3).signed().manifest()));
        assertTrue(packaged.accepts(release(4, 3).signed().manifest()));
    }

    @Test
    public void reportsVerifiedOffersBeforeBlockedArchiveAndRetriesAfterFailure() throws Exception {
        Context target = InstrumentationRegistry.getInstrumentation().getTargetContext();
        Context isolated = new ContextWrapper(target) {
            @Override public File getCacheDir() { return root; }
            @Override public File getFilesDir() { return root; }
        };
        int nativeVersion = BuildConfig.VERSION_CODE;
        int builtin = BuildConfig.BUILTIN_WEB_VERSION;
        int available = builtin + 1;
        Release next = release(available, nativeVersion, nativeVersion + 1);
        UpdateStore store = new UpdateStore(root, signingKey.getPublic(), nativeVersion, builtin);
        AtomicReference<byte[]> manifest = new AtomicReference<>(next.signed().envelope());
        AtomicInteger downloads = new AtomicInteger();
        CountDownLatch started = new CountDownLatch(1);
        CountDownLatch allowFailure = new CountDownLatch(1);
        UpdateTransport transport = new UpdateTransport(null) {
            @Override Network activeNetwork() { return null; }
            @Override ManifestResponse fetchManifest(Network network) { return new ManifestResponse(manifest.get(), Collections.emptyMap()); }
            @Override void requireDownloadNetwork(Network network, boolean allowMetered) {}

            @Override
            void fetchArchive(boolean allowMetered, UpdateRelease offered, File file, UpdateDownload.Cancellation cancellation,
                              Consumer<UpdateDownload.Progress> progress) throws IOException {
                UpdateManifest release = offered.manifest();
                if (downloads.incrementAndGet() == 1) {
                    progress.accept(new UpdateDownload.Progress(release.webBytes() / 2, release.webBytes(),
                        UpdateDownload.Source.MIRROR, false));
                    started.countDown();
                    try {
                        if (!allowFailure.await(10, TimeUnit.SECONDS)) throw new IOException("Test did not release first download");
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        throw new IOException(e);
                    }
                    throw new IOException("Interrupted archive transfer");
                }
                try (FileOutputStream output = new FileOutputStream(file)) {
                    output.write(next.archive());
                }
                progress.accept(new UpdateDownload.Progress(release.webBytes(), release.webBytes(),
                    UpdateDownload.Source.ORIGIN, true));
                UpdateArchive.verify(file, release.webBytes(), release.webSha256(), cancellation::canceled);
            }
        };
        ExecutorService checks = Executors.newSingleThreadExecutor();
        ExecutorService archive = Executors.newSingleThreadExecutor();
        try {
            DailyUpdates updates = new DailyUpdates(isolated, signingKey.getPublic(), store, transport, checks, archive, Runnable::run);
            Object owner = new Object();
            assertNull(updates.openActivity(owner));
            assertFalse(updates.startup.ready(owner, null).restarting());
            BlockingQueue<JSObject> events = new LinkedBlockingQueue<>();
            BlockingQueue<JSObject> replies = new LinkedBlockingQueue<>();
            updates.addStatusListener(events::add);
            updates.check(false, replies::add);

            JSObject discovered = awaitStatus(events, status -> "available".equals(status.getString("state")));
            assertEquals(available, discovered.getInt("availableWebVersion"));
            assertEquals(nativeVersion + 1, discovered.getInt("availableNativeVersion"));
            assertEquals(available, awaitStatus(replies, status -> true).getInt("availableWebVersion"));
            assertTrue(started.await(5, TimeUnit.SECONDS));
            assertNull(store.staged());
            JSObject transferring = awaitStatus(events, status -> "mirror".equals(status.getString("webDownloadSource")));
            assertEquals("downloading", transferring.getString("state"));
            assertEquals(next.archive().length, transferring.getLong("webTotalBytes"));
            assertEquals(next.archive().length / 2, transferring.getLong("webDownloadedBytes"));
            assertEquals(next.archive().length / 2 * 100 / next.archive().length, transferring.getInt("webProgress"));

            updates.check(false, replies::add);
            assertEquals(available, awaitStatus(replies, status -> true).getInt("availableWebVersion"));
            allowFailure.countDown();
            JSObject failed = awaitStatus(events, status -> "error".equals(status.getString("state")));
            assertEquals(available, failed.getInt("availableWebVersion"));
            assertFalse(failed.has("webProgress"));
            assertEquals(1, downloads.get());
            assertNull(store.staged());

            manifest.set(new byte[] {1});
            updates.check(false, replies::add);
            JSObject invalid = awaitStatus(replies, status -> true);
            assertEquals("error", invalid.getString("state"));
            assertEquals(nativeVersion + 1, invalid.getInt("availableNativeVersion"));

            updates.downloadWeb(available, false);
            JSObject verifying = awaitStatus(events, status -> "verifying".equals(status.getString("state")));
            assertEquals("origin", verifying.getString("webDownloadSource"));
            assertEquals(100, verifying.getInt("webProgress"));
            JSObject staged = awaitStatus(events, status -> status.getInteger("stagedWebVersion", 0) == available);
            assertEquals("staged", staged.getString("state"));
            assertFalse(staged.has("webDownloadedBytes"));
            assertEquals(2, downloads.get());
            assertEquals(builtin, updates.startup.webVersion());
            UpdateStore reopenedStore = new UpdateStore(root, signingKey.getPublic(), nativeVersion, builtin);
            assertEquals(next.signed().manifest(), reopenedStore.readLastCheckedRelease().manifest());
            UpdateStartup reopened = new UpdateStartup(reopenedStore);
            assertNull(reopened.openActivity(new Object()));

            UpdateStartup.Readiness approved = updates.startup.apply(owner, available, false, true);
            assertPage(approved.navigation().site(), next.page());
            assertFalse(updates.startup.ready(owner, approved.navigation().trialToken()).restarting());
        } finally {
            allowFailure.countDown();
            checks.shutdownNow();
            archive.shutdownNow();
        }
    }

    @Test
    public void supersedingTheSameWebVersionCancelsOldProgressAndUsesTheNewDigest() throws Exception {
        Context target = InstrumentationRegistry.getInstrumentation().getTargetContext();
        Context isolated = new ContextWrapper(target) {
            @Override public File getCacheDir() { return root; }
            @Override public File getFilesDir() { return root; }
        };
        int nativeVersion = BuildConfig.VERSION_CODE;
        int builtin = BuildConfig.BUILTIN_WEB_VERSION;
        int version = builtin + 1;
        Release old = release(version, nativeVersion, nativeVersion, "<!doctype html>Old");
        Release next = release(version, nativeVersion, nativeVersion, "<!doctype html>Next");
        UpdateStore store = new UpdateStore(root, signingKey.getPublic(), nativeVersion, builtin);
        AtomicReference<byte[]> manifest = new AtomicReference<>(old.signed().envelope());
        AtomicReference<File> oldFile = new AtomicReference<>();
        CountDownLatch oldStarted = new CountDownLatch(1);
        CountDownLatch letOldFinish = new CountDownLatch(1);
        UpdateTransport transport = new UpdateTransport(null) {
            @Override Network activeNetwork() { return null; }
            @Override ManifestResponse fetchManifest(Network network) { return new ManifestResponse(manifest.get(), Collections.emptyMap()); }

            @Override
            void fetchArchive(boolean allowMetered, UpdateRelease release, File file, UpdateDownload.Cancellation cancellation,
                              Consumer<UpdateDownload.Progress> progress) throws IOException {
                UpdateManifest offered = release.manifest();
                if (offered.equals(old.signed().manifest())) {
                    oldFile.set(file);
                    try (FileOutputStream output = new FileOutputStream(file)) { output.write(old.archive()); }
                    oldStarted.countDown();
                    try {
                        if (!letOldFinish.await(10, TimeUnit.SECONDS)) throw new IOException("Test did not release stale download");
                    } catch (InterruptedException e) {
                        Thread.currentThread().interrupt();
                        throw new IOException(e);
                    }
                    assertTrue(cancellation.canceled());
                    progress.accept(new UpdateDownload.Progress(offered.webBytes(), offered.webBytes(),
                        UpdateDownload.Source.MIRROR, true));
                    return;
                }
                assertEquals(next.signed().manifest(), offered);
                assertFalse(oldFile.get().equals(file));
                assertFalse(oldFile.get().exists());
                try (FileOutputStream output = new FileOutputStream(file)) { output.write(next.archive()); }
                UpdateArchive.verify(file, offered.webBytes(), offered.webSha256(), cancellation::canceled);
                progress.accept(new UpdateDownload.Progress(offered.webBytes(), offered.webBytes(),
                    UpdateDownload.Source.ORIGIN, true));
            }
        };
        ExecutorService checks = Executors.newSingleThreadExecutor();
        ExecutorService archive = Executors.newSingleThreadExecutor();
        try {
            DailyUpdates updates = new DailyUpdates(isolated, signingKey.getPublic(), store, transport, checks, archive, Runnable::run);
            BlockingQueue<JSObject> events = new LinkedBlockingQueue<>();
            BlockingQueue<JSObject> replies = new LinkedBlockingQueue<>();
            updates.addStatusListener(events::add);
            updates.check(false, replies::add);
            awaitStatus(replies, status -> true);
            assertTrue(oldStarted.await(5, TimeUnit.SECONDS));

            manifest.set(next.signed().envelope());
            updates.check(false, replies::add);
            awaitStatus(replies, status -> true);
            letOldFinish.countDown();

            awaitStatus(events, status -> {
                assertFalse("mirror".equals(status.getString("webDownloadSource")));
                return status.getInteger("stagedWebVersion", 0) == version;
            });
            assertPage(store.staged().directory(), next.page());
        } finally {
            letOldFinish.countDown();
            checks.shutdownNow();
            archive.shutdownNow();
        }
    }

    @Test
    public void recoversAfterInterruptedTrialAndSkipsTheFailedVersion() throws Exception {
        Release second = confirmSecondRelease();
        Release third = release(3, NATIVE_VERSION);
        assertTrue(stage(openStore(), third, third.archive()));

        UpdateStore beforeFailure = openStore();
        UpdateStartup cold = new UpdateStartup(beforeFailure);
        Object first = new Object();
        assertPage(cold.openActivity(first), second.page());
        cold.ready(first, null);
        UpdateStartup.Readiness trial = cold.apply(first, 3, false, true);
        assertPage(trial.navigation().site(), third.page());
        assertEquals(2, beforeFailure.active().version());

        UpdateStore recovered = openStore();
        UpdateStartup afterFailure = new UpdateStartup(recovered);
        Object restarted = new Object();
        assertPage(afterFailure.openActivity(restarted), second.page());
        assertFalse(afterFailure.ready(restarted, null).restarting());
        assertNull(recovered.staged());
        assertEquals(3, recovered.failedVersion());
        assertFalse(recovered.accepts(third.signed().manifest()));

        Release fourth = release(4, NATIVE_VERSION);
        assertTrue(stage(recovered, fourth, fourth.archive()));
    }

    @Test
    public void timeoutReturnsToLastConfirmedPageAndCannotAcceptStaleReadiness() throws Exception {
        Release second = confirmSecondRelease();
        Release third = release(3, NATIVE_VERSION);
        assertTrue(stage(openStore(), third, third.archive()));
        UpdateStore store = openStore();
        UpdateStartup startup = new UpdateStartup(store);
        Object activity = new Object();
        assertPage(startup.openActivity(activity), second.page());
        startup.ready(activity, null);

        String token = startup.apply(activity, 3, false, true).navigation().trialToken();
        assertNull(startup.expire(activity, "other-document"));
        UpdateStartup.Navigation fallback = startup.expire(activity, token);
        assertNull(fallback.trialToken());
        assertPage(fallback.site(), second.page());
        assertEquals(2, startup.webVersion());
        assertTrue(startup.ready(activity, token).restarting());
        assertFalse(startup.ready(activity, null).restarting());
        assertEquals(3, store.failedVersion());
        assertEquals(UpdateStartup.Block.CHANGED, startup.apply(activity, 3, false, true).blocked());
        assertFalse(stage(store, third, third.archive()));
        assertNull(openStore().staged());
    }

    @Test
    public void activityReplacementDuringTrialReturnsToConfirmedPage() throws Exception {
        Release second = confirmSecondRelease();
        Release third = release(3, NATIVE_VERSION);
        UpdateStore store = openStore();
        assertTrue(stage(store, third, third.archive()));
        UpdateStartup startup = new UpdateStartup(store);
        Object first = new Object();
        assertPage(startup.openActivity(first), second.page());
        startup.ready(first, null);
        String token = startup.apply(first, 3, false, true).navigation().trialToken();

        Object recreated = new Object();
        assertPage(startup.openActivity(recreated), second.page());
        assertTrue(startup.ready(first, token).restarting());
        assertFalse(startup.ready(recreated, null).restarting());
        assertNull(store.staged());
        assertEquals(3, store.failedVersion());
    }

    @Test
    public void damagedStagedIndexIsDiscardedOnce() throws Exception {
        UpdateStore store = openStore();
        Release second = release(2, NATIVE_VERSION);
        assertTrue(stage(store, second, second.archive()));
        assertTrue(new File(store.staged().directory(), "index.html").delete());
        UpdateStartup startup = new UpdateStartup(store);
        Object activity = new Object();
        startup.openActivity(activity);
        startup.ready(activity, null);

        assertEquals(UpdateStartup.Block.CHANGED, startup.apply(activity, 2, false, true).blocked());
        assertEquals(2, store.failedVersion());
        assertNull(store.staged());
        assertFalse(openStore().accepts(second.signed().manifest()));
    }

    @Test
    public void rejectsBadSignatureDamagedArchiveAndIncompatibleNativeVersion() throws Exception {
        Release second = confirmSecondRelease();
        Release third = release(3, NATIVE_VERSION);
        JSONObject tampered = new JSONObject(new String(third.signed().envelope(), StandardCharsets.UTF_8));
        byte[] signature = Base64.decode(tampered.getString("signature"), Base64.NO_WRAP);
        signature[0] ^= 1;
        tampered.put("signature", Base64.encodeToString(signature, Base64.NO_WRAP));
        byte[] tamperedEnvelope = tampered.toString().getBytes(StandardCharsets.UTF_8);
        assertThrows(GeneralSecurityException.class, () -> UpdateManifest.verify(tamperedEnvelope, signingKey.getPublic()));

        UpdateStore store = openStore();
        byte[] corrupted = third.archive().clone();
        corrupted[corrupted.length - 1] ^= 1;
        assertThrows(IOException.class, () -> stage(store, third, corrupted));
        assertNull(store.staged());
        assertFalse(new File(root, third.signed().manifest().bundleId()).exists());
        assertPage(store.active().directory(), second.page());

        Release incompatible = release(4, NATIVE_VERSION + 1);
        assertFalse(stage(store, incompatible, incompatible.archive()));
        assertNull(store.staged());
        assertPage(store.active().directory(), second.page());
    }

    @Test
    public void associatesDistinctMirrorHeadersOnlyWithAVerifiedManifest() throws Exception {
        Release first = release(2, NATIVE_VERSION);
        String apk = "https://mirror.example/releases/2.apk";
        String web = "https://mirror.example/releases/2.zip";
        Map<String, List<String>> headers = Map.of(
            "x-fitness-mirror-hints", List.of("1"),
            "X-Fitness-Apk-Mirror", List.of(apk),
            "X-Fitness-Web-Mirror", List.of(web),
            "X-Fitness-Apk-CDN", List.of("https://cdn.example/asset?token=fixture"));
        UpdateRelease checked = new UpdateTransport.ManifestResponse(first.signed().envelope(), headers)
            .verify(signingKey.getPublic());
        assertEquals(apk, checked.apkMirror().permanent().toString());
        assertEquals(web, checked.webMirror().permanent().toString());
        assertFalse(checked.toString().contains("token=fixture"));

        JSONObject tampered = new JSONObject(new String(first.signed().envelope(), StandardCharsets.UTF_8));
        byte[] signature = Base64.decode(tampered.getString("signature"), Base64.NO_WRAP);
        signature[0] ^= 1;
        tampered.put("signature", Base64.encodeToString(signature, Base64.NO_WRAP));
        assertThrows(GeneralSecurityException.class, () -> new UpdateTransport.ManifestResponse(
            tampered.toString().getBytes(StandardCharsets.UTF_8), headers).verify(signingKey.getPublic()));

        UpdateRelease duplicate = UpdateRelease.verify(first.signed().envelope(), signingKey.getPublic(), Map.of(
            UpdateRelease.MIRROR_HINTS, List.of("1"),
            "x-fitness-apk-mirror", List.of(apk),
            "X-Fitness-Apk-Mirror", List.of(web),
            "X-Fitness-Web-Mirror", List.of(web)));
        assertNull(duplicate.apkMirror().permanent());
        assertEquals(web, duplicate.webMirror().permanent().toString());

        UpdateRelease legacy = UpdateRelease.verify(first.signed().envelope(), signingKey.getPublic(),
            Map.of("X-Fitness-Apk-Mirror", List.of(apk)));
        assertNull(legacy.apkMirror());
    }

    @Test
    public void reopensLegacyMetadataAndReusesOnlyPermanentHintsForMatchingDigests() throws Exception {
        Release first = release(2, NATIVE_VERSION);
        UpdateStore store = openStore();
        try (FileOutputStream output = new FileOutputStream(new File(root, "last-checked-manifest.json"))) {
            output.write(first.signed().envelope());
        }
        UpdateRelease olderCache = store.readLastCheckedRelease();
        assertEquals(first.signed().manifest(), olderCache.manifest());
        assertNull(olderCache.apkMirror());
        assertNull(olderCache.webMirror());

        String apk = "https://mirror.example/releases/2.apk";
        String web = "https://mirror.example/releases/2.zip";
        UpdateRelease checked = UpdateRelease.verify(first.signed().envelope(), signingKey.getPublic(), Map.of(
            UpdateRelease.MIRROR_HINTS, List.of("1"),
            "X-Fitness-Apk-Mirror", List.of(apk),
            "X-Fitness-Web-Mirror", List.of(web),
            "X-Fitness-Apk-CDN", List.of("https://cdn.example/apk?token=fixture"),
            "X-Fitness-Web-CDN", List.of("https://cdn.example/web?token=fixture")));
        store.rememberCheckedRelease(checked);
        try (FileInputStream input = new FileInputStream(new File(root, "last-checked-release.properties"))) {
            String cached = new String(UpdateArchive.readBounded(input, 16_384), StandardCharsets.UTF_8);
            assertFalse(cached.contains("token"));
            assertFalse(cached.contains("cdn.example"));
        }
        UpdateRelease reopened = openStore().readLastCheckedRelease();
        assertEquals(checked.manifest(), reopened.manifest());
        assertEquals(apk, reopened.apkMirror().permanent().toString());
        assertEquals(web, reopened.webMirror().permanent().toString());

        Release second = release(3, NATIVE_VERSION);
        JSONObject envelope = new JSONObject(new String(second.signed().envelope(), StandardCharsets.UTF_8));
        byte[] payload = Base64.decode(envelope.getString("payload"), Base64.NO_WRAP);
        JSONObject newMetadata = new JSONObject(new String(payload, StandardCharsets.UTF_8));
        newMetadata.put("apkSha256", reopened.manifest().apkSha256());
        byte[] rotated = sign(newMetadata);
        UpdateRelease legacy = UpdateRelease.verify(rotated, signingKey.getPublic(), Collections.emptyMap()).reuseMirrors(reopened);
        assertEquals(apk, legacy.apkMirror().permanent().toString());
        assertNull(legacy.webMirror());

        UpdateRelease disabled = UpdateRelease.verify(rotated, signingKey.getPublic(),
            Map.of(UpdateRelease.MIRROR_HINTS, List.of("1"))).reuseMirrors(legacy);
        store.rememberCheckedRelease(disabled);
        UpdateRelease current = openStore().readLastCheckedRelease();
        assertEquals(disabled.manifest(), current.manifest());
        assertNotNull(current.apkMirror());
        assertNull(current.apkMirror().permanent());
        assertNotNull(current.webMirror());
        assertNull(current.webMirror().permanent());
    }

    private Release confirmSecondRelease() throws Exception {
        Release second = release(2, NATIVE_VERSION);
        assertTrue(stage(openStore(), second, second.archive()));
        UpdateStartup startup = new UpdateStartup(openStore());
        Object activity = new Object();
        assertNull(startup.openActivity(activity));
        assertFalse(startup.ready(activity, null).restarting());
        String token = startup.apply(activity, 2, false, true).navigation().trialToken();
        assertFalse(startup.ready(activity, token).restarting());
        return second;
    }

    private UpdateStore openStore() throws IOException {
        return new UpdateStore(root, signingKey.getPublic(), NATIVE_VERSION, 1);
    }

    private static Release release(int version, int minimumNative) throws Exception {
        return release(version, minimumNative, minimumNative);
    }

    private static Release release(int version, int minimumNative, int maximumNative) throws Exception {
        String page = "<!doctype html><title>Web " + version + "</title><p>Web " + version + "</p>";
        return release(version, minimumNative, maximumNative, page);
    }

    private static Release release(int version, int minimumNative, int maximumNative, String page) throws Exception {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        try (ZipOutputStream zip = new ZipOutputStream(bytes)) {
            zip.putNextEntry(new ZipEntry("index.html"));
            zip.write(page.getBytes(StandardCharsets.UTF_8));
            zip.closeEntry();
        }
        byte[] archive = bytes.toByteArray();
        String digest = UpdateArchive.hex(UpdateArchive.sha256().digest(archive));
        JSONObject manifest = new JSONObject()
            .put("schema", 1)
            .put("channel", "android-daily")
            .put("webVersion", version)
            .put("nativeMin", minimumNative)
            .put("nativeMax", maximumNative)
            .put("webSha256", digest)
            .put("webBytes", archive.length)
            .put("nativeVersion", maximumNative)
            .put("nativeLabel", "1.1")
            .put("apkSha256", digest)
            .put("apkBytes", archive.length);
        UpdateManifest.Signed signed = UpdateManifest.verify(sign(manifest), signingKey.getPublic());
        return new Release(signed, archive, page);
    }

    private static byte[] sign(JSONObject manifest) throws Exception {
        byte[] payload = ("\n" + manifest + "\n").getBytes(StandardCharsets.UTF_8);
        Signature signer = Signature.getInstance("SHA256withRSA");
        signer.initSign(signingKey.getPrivate());
        signer.update(payload);
        JSONObject envelope = new JSONObject()
            .put("payload", Base64.encodeToString(payload, Base64.NO_WRAP))
            .put("signature", Base64.encodeToString(signer.sign(), Base64.NO_WRAP));
        return envelope.toString().getBytes(StandardCharsets.UTF_8);
    }

    private static JSObject awaitStatus(BlockingQueue<JSObject> statuses, Predicate<JSObject> matches) throws Exception {
        long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5);
        while (true) {
            JSObject next = statuses.poll(Math.max(0, deadline - System.nanoTime()), TimeUnit.NANOSECONDS);
            assertNotNull("Timed out waiting for update status", next);
            if (matches.test(next)) return next;
        }
    }

    private static boolean stage(UpdateStore store, Release release, byte[] body) throws IOException {
        File temporary = store.createDownloadDirectory();
        try {
            File archive = new File(temporary, "bundle.zip");
            try (FileOutputStream output = new FileOutputStream(archive)) {
                output.write(body);
            }
            return store.stage(release.signed(), temporary, archive);
        } finally {
            UpdateStore.remove(temporary);
        }
    }

    private static void assertPage(File site, String expected) throws IOException {
        assertNotNull(site);
        try (FileInputStream input = new FileInputStream(new File(site, "index.html"))) {
            assertEquals(expected, new String(UpdateArchive.readBounded(input, 10_000), StandardCharsets.UTF_8));
        }
    }
}
