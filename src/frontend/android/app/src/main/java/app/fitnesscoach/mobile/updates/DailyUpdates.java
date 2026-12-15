package app.fitnesscoach.mobile.updates;

import android.content.Context;
import android.content.res.AssetManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.SystemClock;
import android.util.Log;
import app.fitnesscoach.mobile.BuildConfig;
import app.fitnesscoach.mobile.R;
import com.getcapacitor.JSObject;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.security.GeneralSecurityException;
import java.security.PublicKey;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;

public final class DailyUpdates {
    private static final long PROGRESS_MIN_INTERVAL_MS = 250;
    private static final long PROGRESS_MAX_INTERVAL_MS = 1_000;
    private static DailyUpdates instance;
    private final Context context;
    private final PublicKey key;
    private final UpdateStore store;
    private final UpdateTransport transport;
    private final ApkUpdateCache apkCache;
    private final Executor manifestWorker;
    private final Executor webWorker;
    private final Executor apkWorker;
    final UpdateStartup startup;
    private final Set<Consumer<JSObject>> listeners = new HashSet<>();
    private final List<Consumer<JSObject>> checkCalls = new ArrayList<>();
    private UpdatePackage.Version installed = new UpdatePackage.Version(BuildConfig.VERSION_CODE, BuildConfig.VERSION_NAME);
    private boolean installedKnown;
    private boolean checkAllowsMetered;
    private long revision;
    private String checkState;
    private String webState;
    private UpdateRelease release;
    private volatile WebDownload webDownload;
    private UpdateDownload.Progress webTransfer;
    private long lastWebReport;
    private File sharedApk;

    private record WebDownload(UpdateRelease release, boolean allowMetered,
                               UpdateDownload.Cancellation cancellation) {}

    record ApkDownload(File file, boolean metered) {}

    private DailyUpdates(Context context, PublicKey key) throws IOException {
        this(context, key, new UpdateStore(new File(context.getNoBackupFilesDir(), "fitness-web-updates"), key,
            BuildConfig.VERSION_CODE, BuildConfig.BUILTIN_WEB_VERSION,
            path -> context.getAssets().open("public/" + path, AssetManager.ACCESS_STREAMING)),
            new UpdateTransport(context.getSystemService(ConnectivityManager.class)),
            Executors.newSingleThreadExecutor(), Executors.newSingleThreadExecutor(), Executors.newSingleThreadExecutor());
    }

    DailyUpdates(Context context, PublicKey key, UpdateStore store, UpdateTransport transport,
                 Executor manifestWorker, Executor webWorker, Executor apkWorker) {
        this.context = context;
        this.key = key;
        this.store = store;
        this.transport = transport;
        this.manifestWorker = manifestWorker;
        this.webWorker = webWorker;
        this.apkWorker = apkWorker;
        startup = new UpdateStartup(store);
        apkCache = new ApkUpdateCache(context.getFilesDir(), context.getCacheDir());
        release = store.readLastCheckedRelease();
        refreshInstalled();
        webWorker.execute(store::prune);
        apkWorker.execute(this::pruneApkCache);
    }

    public static synchronized DailyUpdates open(Context context) {
        if (instance != null) return instance;
        try (InputStream input = context.getResources().openRawResource(R.raw.fitness_updates_public)) {
            PublicKey key = UpdateManifest.readKey(UpdateArchive.readBounded(input, 4096));
            instance = new DailyUpdates(context.getApplicationContext(), key);
            return instance;
        } catch (IOException | GeneralSecurityException e) {
            Log.w(UpdateStore.TAG, "Local update verification unavailable");
            return null;
        }
    }

    public File openActivity(Object owner) {
        return startup.openActivity(owner);
    }

    synchronized void addStatusListener(Consumer<JSObject> listener) {
        listeners.add(listener);
    }

    synchronized void removeStatusListener(Consumer<JSObject> listener) {
        listeners.remove(listener);
    }

    synchronized JSObject status() {
        UpdateStore.Site staged = store.staged();
        UpdateManifest.Apk apk = nativeOffer();
        UpdateRelease web = webOffer();
        UpdateDownload.Progress transfer = web != null && webDownload != null
            && web.manifest().equals(webDownload.release().manifest()) ? webTransfer : null;
        String result = transfer == null ? checkState : transfer.verifying() ? "verifying" : "downloading";
        if (result == null) {
            if (web != null) result = webState == null ? "available" : webState;
            else result = apk != null ? "native" : staged != null ? "staged" : "idle";
        }
        JSObject status = status(true, installed, startup.webVersion(), result);
        status.put("updateRevision", revision);
        status.put("activationSupported", true);
        status.put("webDownloadSupported", true);
        status.put("nativeInstallSupported", true);
        status.put("apkDownloadSupported", true);
        if (staged != null) status.put("stagedWebVersion", staged.version());
        if (web != null) status.put("availableWebVersion", web.manifest().webVersion());
        if (transfer != null) {
            status.put("webDownloadedBytes", transfer.downloaded());
            status.put("webTotalBytes", transfer.total());
            status.put("webProgress", transfer.percentage());
            if (transfer.source() != null) status.put("webDownloadSource", transfer.source().label);
        }
        int failedVersion = store.failedVersion();
        if (failedVersion > 0) status.put("failedWebVersion", failedVersion);
        if (apk != null) {
            status.put("availableNativeVersion", apk.version());
            status.put("availableNativeLabel", apk.label());
            status.put("installTotalBytes", apk.bytes());
            boolean ready = apkCache.ready(apk);
            if (ready) status.put("apkDownloaded", true);
            status.put("installDownloadedBytes", ready ? apk.bytes() : apkCache.retained(apk));
        }
        return status;
    }

    static JSObject disabledStatus() {
        return status(false, new UpdatePackage.Version(BuildConfig.VERSION_CODE, BuildConfig.VERSION_NAME),
            BuildConfig.BUILTIN_WEB_VERSION, "idle");
    }

    synchronized boolean refreshInstalled() {
        boolean previouslyKnown = installedKnown;
        try {
            UpdatePackage.Version current = UpdatePackage.installedVersion(context);
            boolean changed = !previouslyKnown || !current.equals(installed);
            installed = current;
            installedKnown = true;
            return changed;
        } catch (IOException | SecurityException e) {
            installedKnown = false;
            return previouslyKnown;
        }
    }

    synchronized boolean isInstalled(int version) {
        return version > 0 && installedKnown && installed.code() >= version;
    }

    synchronized UpdateManifest.Apk nativeOffer() {
        return installedKnown && release != null && release.manifest().nativeVersion() > installed.code()
            ? release.manifest().apk() : null;
    }

    synchronized void check(boolean allowMetered, Consumer<JSObject> complete) {
        checkCalls.add(complete);
        checkAllowsMetered |= allowMetered;
        if (checkCalls.size() > 1) return;
        checkState = "checking";
        publish();
        manifestWorker.execute(this::checkRelease);
    }

    private void checkRelease() {
        Network network = null;
        UpdateRelease checked = null;
        String result = null;
        try {
            refreshInstalled();
            network = transport.activeNetwork();
            checked = transport.fetchManifest(network).verify(key);
        } catch (UpdateTransport.OfflineException e) {
            result = "offline";
        } catch (IOException | GeneralSecurityException | RuntimeException e) {
            result = failure(network, "Update manifest check failed", e);
        }
        if (checked != null) checked = rememberCheckedRelease(checked);
        finishCheck(checked, result);
    }

    private UpdateRelease rememberCheckedRelease(UpdateRelease checked) {
        synchronized (this) {
            checked = checked.reuseMirrors(release);
        }
        store.rememberCheckedRelease(checked);
        return checked;
    }

    private synchronized void finishCheck(UpdateRelease checked, String result) {
        checkState = result;
        if (result == null) {
            boolean changed = release == null || !release.manifest().equals(checked.manifest());
            release = checked;
            if (changed) {
                clearWebDownload();
                webState = null;
                apkWorker.execute(this::pruneApkCache);
            }
        }
        publish();
        boolean allowMetered = checkAllowsMetered;
        checkAllowsMetered = false;
        List<Consumer<JSObject>> completed = new ArrayList<>(checkCalls);
        checkCalls.clear();
        for (Consumer<JSObject> complete : completed) complete.accept(status());
        UpdateRelease offered = webOffer();
        if (result == null && offered != null) startWebDownload(offered, allowMetered);
    }

    synchronized JSObject downloadWeb(int version, boolean allowMetered) {
        UpdateRelease offered = webOffer();
        if (offered != null && offered.manifest().webVersion() == version) {
            if (!"checking".equals(checkState)) checkState = null;
            startWebDownload(offered, allowMetered);
        }
        return status();
    }

    private void startWebDownload(UpdateRelease offered, boolean allowMetered) {
        if (webDownload != null && (webDownload.allowMetered() || !allowMetered || webTransfer.verifying())) return;
        clearWebDownload();
        WebDownload download = new WebDownload(offered, allowMetered, new UpdateDownload.Cancellation());
        webDownload = download;
        webState = null;
        webTransfer = new UpdateDownload.Progress(0, offered.manifest().webBytes(), null, false);
        lastWebReport = SystemClock.elapsedRealtime();
        publish();
        webWorker.execute(() -> downloadWeb(download));
    }

    private void downloadWeb(WebDownload download) {
        if (webDownload != download) return;
        UpdateRelease offered = download.release();
        File temporary = null;
        File archive = null;
        boolean staged = false;
        String result = null;
        try {
            archive = store.webDownloadFile(offered.manifest());
            transport.fetchArchive(download.allowMetered(), offered, archive, download.cancellation(),
                transfer -> reportWebTransfer(download, transfer));
            if (webDownload != download) return;
            temporary = store.createDownloadDirectory();
            store.prepareStage(offered.signed(), temporary, archive);
            synchronized (this) {
                if (webDownload == download) staged = store.publishStage(offered.signed(), temporary);
            }
        } catch (UpdateTransport.MeteredNetworkException e) {
            result = "metered";
        } catch (UpdateTransport.OfflineException e) {
            result = "offline";
        } catch (IOException | RuntimeException e) {
            if (webDownload == download) result = failure(null, "Web update download failed", e);
        } finally {
            finishWebDownload(download, result);
            if (temporary != null) UpdateStore.remove(temporary);
            if (staged) {
                UpdateStore.remove(archive);
                store.prune();
            }
        }
    }

    private synchronized void reportWebTransfer(WebDownload download, UpdateDownload.Progress transfer) {
        if (webDownload != download) return;
        UpdateDownload.Progress previous = webTransfer;
        long now = SystemClock.elapsedRealtime();
        if (shouldReport(transfer, previous, now - lastWebReport)) {
            webTransfer = transfer;
            lastWebReport = now;
            publish();
        }
    }

    private synchronized void finishWebDownload(WebDownload download, String result) {
        if (webDownload != download) return;
        clearWebDownload();
        if (!"checking".equals(checkState)) checkState = null;
        webState = result;
        publish();
    }

    private void clearWebDownload() {
        if (webDownload != null) webDownload.cancellation().cancel();
        webDownload = null;
        webTransfer = null;
    }

    private UpdateRelease webOffer() {
        return release != null && installedKnown && installed.code() == BuildConfig.VERSION_CODE && store.accepts(release.manifest())
            ? release : null;
    }

    void downloadApk(UpdateManifest.Apk apk, boolean allowMetered, UpdateDownload.Cancellation cancellation,
                     Consumer<UpdateDownload.Progress> progress,
                     Consumer<ApkDownload> complete) {
        apkWorker.execute(() -> {
            File verified = null;
            boolean metered = false;
            BooleanSupplier canceled = () -> cancellation.canceled() || !apk.equals(nativeOffer());
            try {
                Consumer<UpdateDownload.Progress> report = throttleApkProgress(progress);
                verified = apkCache.prepare(apk, canceled, report,
                    partial -> transport.fetchApk(requireApkRelease(apk), partial, allowMetered, cancellation, canceled, report),
                    file -> UpdatePackage.verify(context, file, apk));
            } catch (UpdateTransport.MeteredNetworkException e) {
                metered = true;
            } catch (IOException | RuntimeException e) {
                if (!canceled.getAsBoolean()) Log.w(UpdateStore.TAG, "APK update failed (" + e.getClass().getSimpleName() + ")");
            } finally {
                complete.accept(new ApkDownload(verified, metered));
            }
        });
    }

    private synchronized UpdateRelease requireApkRelease(UpdateManifest.Apk apk) throws IOException {
        UpdateTransport.requireNotCanceled(() -> !apk.equals(nativeOffer()));
        return release;
    }

    synchronized boolean shareApk(UpdateManifest.Apk apk, File file) {
        if (!apk.equals(nativeOffer()) || !apkCache.readyFile(apk).equals(file) || file.length() != apk.bytes()) return false;
        sharedApk = file;
        return true;
    }

    synchronized void releaseApk(File file) {
        if (!file.equals(sharedApk)) return;
        sharedApk = null;
        apkWorker.execute(this::pruneApkCache);
    }

    private synchronized void pruneApkCache() {
        apkCache.prune(nativeOffer(), installedKnown && release != null, sharedApk);
    }

    private static boolean shouldReport(UpdateDownload.Progress next, UpdateDownload.Progress previous, long elapsed) {
        if (previous == null) return true;
        boolean milestone = next.verifying() != previous.verifying() || next.source() != previous.source()
            || next.downloaded() < previous.downloaded()
            || (next.source() == null && previous.downloaded() == 0 && next.downloaded() > 0);
        boolean newPercentage = elapsed >= PROGRESS_MIN_INTERVAL_MS && next.percentage() != previous.percentage();
        boolean bytesReceived = elapsed >= PROGRESS_MAX_INTERVAL_MS && next.downloaded() != previous.downloaded();
        return milestone || newPercentage || bytesReceived;
    }

    private static Consumer<UpdateDownload.Progress> throttleApkProgress(Consumer<UpdateDownload.Progress> progress) {
        return new Consumer<>() {
            private UpdateDownload.Progress last;
            private long lastReported;

            @Override
            public void accept(UpdateDownload.Progress next) {
                long now = SystemClock.elapsedRealtime();
                if (!shouldReport(next, last, now - lastReported)) return;
                last = next;
                lastReported = now;
                progress.accept(next);
            }
        };
    }

    private void publish() {
        revision++;
        for (Consumer<JSObject> listener : listeners) listener.accept(status());
    }

    private String failure(Network network, String message, Exception error) {
        if (network != null && !transport.connected(network)) return "offline";
        Log.w(UpdateStore.TAG, message + " (" + error.getClass().getSimpleName() + ")");
        return "error";
    }

    private static JSObject status(boolean enabled, UpdatePackage.Version installed, int webVersion, String state) {
        JSObject result = new JSObject();
        result.put("enabled", enabled);
        result.put("nativeVersion", installed.code());
        result.put("nativeLabel", installed.label());
        result.put("webVersion", webVersion);
        result.put("state", state);
        return result;
    }
}
