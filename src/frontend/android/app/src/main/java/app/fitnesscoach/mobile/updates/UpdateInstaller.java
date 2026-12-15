package app.fitnesscoach.mobile.updates;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.FileProvider;
import app.fitnesscoach.mobile.MainActivity;
import com.getcapacitor.JSObject;
import java.io.File;
import java.util.function.Predicate;

final class UpdateInstaller {
    private static final String APK_TYPE = "application/vnd.android.package-archive";

    enum Request {
        ACCEPTED("accepted"), BUSY("busy"), CHANGED("changed"), INSTALLED("installed"),
        BLOCKED("blocked"), UNAVAILABLE("unavailable");

        final String value;

        Request(String value) {
            this.value = value;
        }
    }

    private enum Phase {
        PERMISSION("permission"), DOWNLOADING("downloading"), DOWNLOADED("downloaded"),
        METERED("metered"), CONFIRMING("confirming"),
        CANCELED("canceled"), ERROR("error"), BLOCKED("blocked"), UNAVAILABLE("unavailable");

        final String value;

        Phase(String value) {
            this.value = value;
        }
    }

    private static final class Attempt {
        final UpdateManifest.Apk target;
        final boolean installRequested;
        final boolean allowTraining;
        final boolean allowMetered;
        final UpdateDownload.Cancellation cancellation = new UpdateDownload.Cancellation();
        boolean returned;
        Uri uri;
        File sharedApk;

        Attempt(UpdateManifest.Apk target, boolean installRequested, boolean allowTraining, boolean allowMetered) {
            this.target = target;
            this.installRequested = installRequested;
            this.allowTraining = allowTraining;
            this.allowMetered = allowMetered;
        }
    }

    private final MainActivity activity;
    private final DailyUpdates updates;
    private final PackageManager packages;
    private final Predicate<Boolean> safeToInstall;
    private final Runnable changed;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ActivityResultLauncher<Intent> settings;
    private final ActivityResultLauncher<Intent> installer;
    private Attempt attempt;
    private Phase phase;
    private UpdateManifest.Apk statusTarget;
    private UpdateDownload.Progress transfer;

    UpdateInstaller(MainActivity activity, DailyUpdates updates, Predicate<Boolean> safeToInstall, Runnable changed) {
        this.activity = activity;
        this.updates = updates;
        this.packages = activity.getPackageManager();
        this.safeToInstall = safeToInstall;
        this.changed = changed;
        settings = activity.getActivityResultRegistry().register("fitness-update-source", activity,
            new ActivityResultContracts.StartActivityForResult(), result -> settingsReturned());
        installer = activity.getActivityResultRegistry().register("fitness-update-installer", activity,
            new ActivityResultContracts.StartActivityForResult(), result -> installerReturned(result.getResultCode()));
    }

    void addStatus(JSObject status) {
        if (statusTarget == null || statusTarget.version() != status.getInteger("availableNativeVersion", 0)
            || !statusTarget.equals(updates.nativeOffer())) return;
        if (phase != null) status.put("installState", phase.value);
        if (phase == Phase.DOWNLOADING && transfer != null) {
            status.put("installProgress", transfer.percentage());
            status.put("installDownloadedBytes", transfer.downloaded());
            status.put("installVerifying", transfer.verifying());
            if (transfer.source() != null) status.put("installDownloadSource", transfer.source().label);
        }
    }

    boolean busy() {
        return attempt != null && attempt.installRequested;
    }

    void resetUnavailable() {
        if (phase == Phase.UNAVAILABLE) phase = null;
    }

    Request prepare(int expectedVersion, boolean allowMetered) {
        updates.refreshInstalled();
        UpdateManifest.Apk target = updates.nativeOffer();
        Request request = checkRequest(expectedVersion, attempt != null, updates.isInstalled(expectedVersion), target);
        if (request != Request.ACCEPTED) return request;
        statusTarget = target;
        attempt = new Attempt(target, false, false, allowMetered);
        download();
        return Request.ACCEPTED;
    }

    Request start(int expectedVersion, boolean blocked, boolean allowTraining) {
        updates.refreshInstalled();
        UpdateManifest.Apk target = updates.nativeOffer();
        Request request = checkRequest(expectedVersion, attempt != null, updates.isInstalled(expectedVersion), target);
        if (request != Request.ACCEPTED) return request;
        statusTarget = target;
        if (blocked || !safeToInstall.test(allowTraining)) {
            finish(Phase.BLOCKED);
            return Request.BLOCKED;
        }
        attempt = new Attempt(target, true, allowTraining, true);
        try {
            if (!sourceAllowed()) return requestSourcePermission();
            download();
            return Request.ACCEPTED;
        } catch (ActivityNotFoundException | SecurityException e) {
            finish(Phase.UNAVAILABLE);
            return Request.UNAVAILABLE;
        }
    }

    static Request checkRequest(int expectedVersion, boolean busy, boolean installed, UpdateManifest.Apk target) {
        if (busy) return Request.BUSY;
        if (installed) return Request.INSTALLED;
        if (target == null || target.version() != expectedVersion) return Request.CHANGED;
        return Request.ACCEPTED;
    }

    void cancel(int expectedVersion) {
        if (phase == Phase.DOWNLOADING && attempt.target.version() == expectedVersion) finish(Phase.CANCELED);
    }

    void pause() {
        if (phase == Phase.PERMISSION || phase == Phase.CONFIRMING) attempt.returned = true;
    }

    void stop() {
        if (phase == Phase.DOWNLOADING && attempt.installRequested) finish(Phase.CANCELED);
    }

    void close() {
        clearAttempt();
        phase = null;
    }

    void windowFocused() {
        boolean versionChanged = updates.refreshInstalled();
        if (attempt != null && updates.isInstalled(attempt.target.version())) {
            finish(null);
        } else if (phase == Phase.PERMISSION && attempt.returned) {
            resumeAfterSettings();
        } else if (phase == Phase.CONFIRMING && attempt.returned) {
            // Some system installers don't send an activity result after returning to this activity.
            installerReturned(Activity.RESULT_CANCELED);
        } else if (versionChanged) changed.run();
    }

    private boolean sourceAllowed() {
        return Build.VERSION.SDK_INT < 26 || packages.canRequestPackageInstalls();
    }

    private Request requestSourcePermission() {
        Intent intent = systemActivity(packages, new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
            Uri.fromParts("package", activity.getPackageName(), null)), null);
        if (intent == null) {
            finish(Phase.UNAVAILABLE);
            return Request.UNAVAILABLE;
        }
        phase = Phase.PERMISSION;
        settings.launch(intent);
        changed.run();
        return Request.ACCEPTED;
    }

    private void settingsReturned() {
        if (phase != Phase.PERMISSION) return;
        attempt.returned = true;
        if (activity.hasWindowFocus()) windowFocused();
    }

    private void resumeAfterSettings() {
        if (!attempt.target.equals(updates.nativeOffer())) {
            finish(null);
            return;
        }
        try {
            if (!sourceAllowed()) finish(Phase.CANCELED);
            else if (!safeToInstall.test(attempt.allowTraining)) finish(Phase.BLOCKED);
            else download();
        } catch (SecurityException e) {
            finish(Phase.UNAVAILABLE);
        }
    }

    private void download() {
        Attempt current = attempt;
        transfer = null;
        phase = Phase.DOWNLOADING;
        changed.run();
        updates.downloadApk(current.target, current.allowMetered, current.cancellation,
            next -> main.post(() -> {
                if (attempt != current) return;
                transfer = next;
                changed.run();
            }), result -> main.post(() -> downloadFinished(current, result)));
    }

    private void downloadFinished(Attempt current, DailyUpdates.ApkDownload result) {
        if (attempt != current) return;
        updates.refreshInstalled();
        if (!current.target.equals(updates.nativeOffer())) finish(null);
        else if (result.metered()) finish(Phase.METERED);
        else if (result.file() == null || result.file().length() != current.target.bytes()) finish(Phase.ERROR);
        else if (!current.installRequested) finish(Phase.DOWNLOADED);
        else if (!safeToInstall.test(current.allowTraining)) finish(Phase.BLOCKED);
        else confirm(current, result.file());
    }

    private void confirm(Attempt current, File file) {
        try {
            if (!sourceAllowed()) {
                finish(Phase.CANCELED);
                return;
            }
            if (!updates.shareApk(current.target, file)) {
                finish(Phase.ERROR);
                return;
            }
            current.sharedApk = file;
            current.uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".updates.apk", file);
            Intent intent = installerIntent(current.uri);
            if (intent == null) {
                finish(Phase.UNAVAILABLE);
                return;
            }
            intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            intent.putExtra(Intent.EXTRA_RETURN_RESULT, true);
            current.returned = false;
            phase = Phase.CONFIRMING;
            installer.launch(intent);
            changed.run();
        } catch (ActivityNotFoundException | IllegalArgumentException | SecurityException e) {
            finish(Phase.UNAVAILABLE);
        }
    }

    @SuppressWarnings("deprecation")
    private Intent installerIntent(Uri apk) {
        Intent install = systemActivity(packages,
            new Intent(Intent.ACTION_INSTALL_PACKAGE).setDataAndType(apk, APK_TYPE), Manifest.permission.INSTALL_PACKAGES);
        if (install != null) return install;
        install = systemActivity(packages, new Intent(Intent.ACTION_INSTALL_PACKAGE, apk), Manifest.permission.INSTALL_PACKAGES);
        if (install != null) return install;
        return systemActivity(packages, new Intent(Intent.ACTION_VIEW).setDataAndType(apk, APK_TYPE),
            Manifest.permission.INSTALL_PACKAGES);
    }

    @SuppressWarnings("deprecation")
    static Intent systemActivity(PackageManager packages, Intent intent, String handlerPermission) {
        for (ResolveInfo result : packages.queryIntentActivities(intent, PackageManager.MATCH_SYSTEM_ONLY | PackageManager.MATCH_DEFAULT_ONLY)) {
            ActivityInfo info = result.activityInfo;
            if (info == null || !info.exported) continue;
            if (handlerPermission != null && packages.checkPermission(handlerPermission, info.packageName) != PackageManager.PERMISSION_GRANTED) {
                continue;
            }
            return intent.setComponent(new ComponentName(info.packageName, info.name));
        }
        return null;
    }

    private void installerReturned(int resultCode) {
        if (phase != Phase.CONFIRMING) return;
        updates.refreshInstalled();
        if (updates.isInstalled(attempt.target.version())) finish(null);
        else finish(resultCode == Activity.RESULT_CANCELED ? Phase.CANCELED : Phase.ERROR);
    }

    private void finish(Phase status) {
        clearAttempt();
        phase = status;
        changed.run();
    }

    private void clearAttempt() {
        Attempt previous = attempt;
        attempt = null;
        if (previous == null) return;
        previous.cancellation.cancel();
        if (previous.uri != null) activity.revokeUriPermission(previous.uri, Intent.FLAG_GRANT_READ_URI_PERMISSION);
        if (previous.sharedApk != null) updates.releaseApk(previous.sharedApk);
    }
}
