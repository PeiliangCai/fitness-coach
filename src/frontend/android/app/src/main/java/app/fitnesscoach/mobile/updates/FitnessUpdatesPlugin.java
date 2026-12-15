package app.fitnesscoach.mobile.updates;

import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import app.fitnesscoach.mobile.MainActivity;
import com.getcapacitor.Bridge;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.WebViewListener;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.util.Objects;
import java.util.UUID;
import java.util.function.Consumer;

@CapacitorPlugin(name = "FitnessUpdates")
public final class FitnessUpdatesPlugin extends Plugin {
    private static final long TRIAL_TIMEOUT_MS = 20_000;
    private final Handler main = new Handler(Looper.getMainLooper());
    private boolean resumed;
    private boolean foregroundPending = true;
    private Runnable watchdog;
    private String navigationUrl;
    private WebViewListener historyListener;
    private UpdateInstaller installer;
    private Consumer<JSObject> updateListener;

    @Override
    public void load() {
        MainActivity activity = activity();
        DailyUpdates updates = activity.getDailyUpdates();
        if (updates != null) {
            installer = new UpdateInstaller(activity, updates, allowTraining -> canInstall(updates, allowTraining),
                () -> notifyListeners("installStatus", status(updates)));
            updateListener = next -> main.post(() -> {
                if (!activity.isDestroyed()) notifyListeners("updateStatus", withInstallStatus(next));
            });
            updates.addStatusListener(updateListener);
        }
    }

    @PluginMethod
    public void status(PluginCall call) {
        main.post(() -> call.resolve(status(activity().getDailyUpdates())));
    }

    @PluginMethod
    public void ready(PluginCall call) {
        MainActivity activity = activity();
        DailyUpdates updates = activity.getDailyUpdates();
        if (updates == null) {
            call.resolve(DailyUpdates.disabledStatus());
            return;
        }
        main.post(() -> {
            Uri page = installedDocument();
            String token = call.getString("trialToken");
            if (page == null || !Objects.equals(page.getQueryParameter("fitnessUpdateTrial"), token)) {
                call.reject("The installed page is unavailable");
                return;
            }
            UpdateStartup.Readiness result = updates.startup.ready(activity.getUpdateOwner(), token);
            if (token != null && !result.restarting() && watchdog != null) {
                main.removeCallbacks(watchdog);
                watchdog = null;
            }
            resolve(call, updates, result);
        });
    }

    @PluginMethod
    public void reportProtection(PluginCall call) {
        MainActivity activity = activity();
        main.post(() -> {
            DailyUpdates updates = activity.getDailyUpdates();
            if (updates != null && installedDocument() != null && updates.startup.pageCanInstall(activity.getUpdateOwner())) {
                boolean blocked = call.getBoolean("blocked", true);
                activity.setWebUpdateProtected(blocked, call.getBoolean("trainingActive", blocked));
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void apply(PluginCall call) {
        MainActivity activity = activity();
        DailyUpdates updates = activity.getDailyUpdates();
        if (updates == null) {
            call.resolve(DailyUpdates.disabledStatus());
            return;
        }
        main.post(() -> {
            boolean automatic = call.getBoolean("automatic", true);
            boolean allowTraining = !automatic && call.getBoolean("allowTraining", false);
            boolean training = !allowTraining && (activity.isTrainingUpdateProtected() || call.getBoolean("trainingActive", true));
            boolean safe = !automatic && canReload() && installedDocument() != null && !call.getBoolean("blocked", true)
                && activity.isWebUpdateAllowed() && (installer == null || !installer.busy());
            try {
                UpdateStartup.Readiness result = updates.startup.apply(activity.getUpdateOwner(), call.getInt("webVersion", 0),
                    training, safe);
                resolve(call, updates, result);
            } catch (IOException e) {
                call.reject("Unable to start the page update");
            }
        });
    }

    @PluginMethod
    public void check(PluginCall call) {
        MainActivity activity = activity();
        DailyUpdates updates = activity.getDailyUpdates();
        if (updates == null) {
            call.resolve(DailyUpdates.disabledStatus());
            return;
        }
        updates.check(call.getBoolean("allowMetered", false), next -> main.post(() -> {
            if (!activity.isDestroyed()) {
                if (installer != null) installer.resetUnavailable();
                call.resolve(withInstallStatus(next));
            }
        }));
    }

    @PluginMethod
    public void downloadWeb(PluginCall call) {
        main.post(() -> {
            DailyUpdates updates = activity().getDailyUpdates();
            JSObject next = updates == null ? DailyUpdates.disabledStatus()
                : updates.downloadWeb(call.getInt("webVersion", 0), call.getBoolean("allowMetered", false));
            call.resolve(withInstallStatus(next));
        });
    }

    @PluginMethod
    public void prepareInstall(PluginCall call) {
        main.post(() -> {
            UpdateInstaller.Request request = UpdateInstaller.Request.UNAVAILABLE;
            if (installer != null && installedDocument() != null) {
                request = installer.prepare(call.getInt("nativeVersion", 0), call.getBoolean("allowMetered", false));
            }
            resolveInstall(call, request);
        });
    }

    @PluginMethod
    public void openInstall(PluginCall call) {
        main.post(() -> {
            UpdateInstaller.Request request = UpdateInstaller.Request.UNAVAILABLE;
            if (installer != null) {
                boolean allowTraining = call.getBoolean("allowTraining", false);
                boolean blocked = (!allowTraining && call.getBoolean("trainingActive", true)) || call.getBoolean("blocked", true);
                request = installer.start(call.getInt("nativeVersion", 0), blocked, allowTraining);
            }
            resolveInstall(call, request);
        });
    }

    @PluginMethod
    public void cancelInstall(PluginCall call) {
        main.post(() -> {
            if (installer != null) installer.cancel(call.getInt("nativeVersion", 0));
            call.resolve(status(activity().getDailyUpdates()));
        });
    }

    @Override
    protected void handleOnResume() {
        resumed = true;
        windowFocused();
    }

    @Override
    protected void handleOnPause() {
        resumed = false;
        if (installer != null) installer.pause();
    }

    @Override
    protected void handleOnStop() {
        foregroundPending = true;
        if (installer != null) installer.stop();
    }

    public void windowFocused() {
        if (activity().getDailyUpdates() == null || !canReload()) return;
        if (installer != null) installer.windowFocused();
        if (foregroundPending) {
            foregroundPending = false;
            notifyListeners("foreground", new JSObject(), true);
        }
    }

    @Override
    protected void handleOnDestroy() {
        if (updateListener != null) activity().getDailyUpdates().removeStatusListener(updateListener);
        if (installer != null) installer.close();
        if (watchdog != null) main.removeCallbacks(watchdog);
        if (historyListener != null) getBridge().removeWebViewListener(historyListener);
    }

    private void resolve(PluginCall call, DailyUpdates updates, UpdateStartup.Readiness result) {
        JSObject status = status(updates);
        if (result.restarting()) status.put("restarting", true);
        if (result.blocked() != null) status.put("applyBlock", result.blocked().value);
        call.resolve(status);
        if (result.navigation() != null) navigate(updates, result.navigation());
    }

    private JSObject status(DailyUpdates updates) {
        return withInstallStatus(updates == null ? DailyUpdates.disabledStatus() : updates.status());
    }

    private JSObject withInstallStatus(JSObject status) {
        if (installer != null) installer.addStatus(status);
        return status;
    }

    private void resolveInstall(PluginCall call, UpdateInstaller.Request request) {
        JSObject status = status(activity().getDailyUpdates());
        status.put("installRequest", request.value);
        call.resolve(status);
    }

    private boolean canInstall(DailyUpdates updates, boolean allowTraining) {
        MainActivity activity = activity();
        return canReload() && installedDocument() != null && activity.isWebUpdateAllowed()
            && (allowTraining || !activity.isTrainingUpdateProtected())
            && updates.startup.pageCanInstall(activity.getUpdateOwner());
    }

    private boolean canReload() {
        MainActivity activity = activity();
        return resumed && !activity.isFinishing() && !activity.isDestroyed() && activity.hasWindowFocus()
            && getBridge().getWebView().isShown();
    }

    private Uri installedDocument() {
        if (activity().isFinishing() || activity().isDestroyed()) return null;
        String address = getBridge().getWebView().getUrl();
        if (address == null) return null;
        Uri page = Uri.parse(address);
        Uri origin = Uri.parse(getBridge().getLocalUrl());
        String path = page.getPath();
        if (!Objects.equals(page.getScheme(), origin.getScheme()) || !Objects.equals(page.getHost(), origin.getHost())
            || page.getPort() != origin.getPort() || (path != null && !path.isEmpty() && !"/".equals(path))) return null;
        return page;
    }

    private void navigate(DailyUpdates updates, UpdateStartup.Navigation navigation) {
        activity().awaitWebUpdateProtection();
        Bridge bridge = getBridge();
        if (navigation.site() == null) {
            bridge.getLocalServer().hostAssets(Bridge.DEFAULT_WEB_ASSET_DIR);
        } else {
            bridge.getLocalServer().hostFiles(navigation.site().getAbsolutePath());
        }

        String token = navigation.trialToken();
        Uri.Builder url = Uri.parse(bridge.getLocalUrl()).buildUpon().path("/");
        if (token == null) url.appendQueryParameter("fitnessUpdateRecovery", UUID.randomUUID().toString());
        else url.appendQueryParameter("fitnessUpdateTrial", token);
        navigationUrl = url.build().toString();
        if (historyListener == null) {
            historyListener = new WebViewListener() {
                @Override
                public void onPageCommitVisible(WebView view, String url) {
                    if (url.equals(navigationUrl)) {
                        view.clearHistory();
                        navigationUrl = null;
                    }
                }
            };
            bridge.addWebViewListener(historyListener);
        }
        bridge.getWebView().loadUrl(navigationUrl);

        if (watchdog != null) main.removeCallbacks(watchdog);
        if (token != null) {
            watchdog = () -> {
                MainActivity activity = activity();
                if (activity.isDestroyed() || activity.isFinishing()) return;
                UpdateStartup.Navigation fallback = updates.startup.expire(activity.getUpdateOwner(), token);
                if (fallback != null) navigate(updates, fallback);
            };
            main.postDelayed(watchdog, TRIAL_TIMEOUT_MS);
        }
    }

    private MainActivity activity() {
        return (MainActivity) getActivity();
    }
}
