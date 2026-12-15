package app.fitnesscoach.mobile;

import android.animation.ValueAnimator;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import androidx.activity.OnBackPressedCallback;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.splashscreen.SplashScreenViewProvider;
import app.fitnesscoach.mobile.launch.BrandLaunchPlugin;
import app.fitnesscoach.mobile.payments.WechatPayPlugin;
import app.fitnesscoach.mobile.planclipboard.FitnessPlanClipboardPlugin;
import app.fitnesscoach.mobile.planscreenshot.FitnessPlanScreenshotPlugin;
import app.fitnesscoach.mobile.restreminder.FitnessRestReminderPlugin;
import app.fitnesscoach.mobile.running.FitnessRunPlugin;
import app.fitnesscoach.mobile.trainingoverlay.FitnessWorkoutOverlayPlugin;
import app.fitnesscoach.mobile.updates.DailyUpdates;
import app.fitnesscoach.mobile.updates.FitnessUpdatesPlugin;
import app.fitnesscoach.mobile.updates.FixedWebViewPlugin;
import com.getcapacitor.BridgeActivity;
import com.getcapacitor.CapConfig;
import com.getcapacitor.PluginHandle;
import com.getcapacitor.ServerPath;
import com.getcapacitor.plugin.WebView;
import java.io.File;
import java.util.Objects;

public class MainActivity extends BridgeActivity {
    private static final String UPDATE_PROTECTION = "fitness-update-protection";
    private static final String TRAINING_UPDATE_PROTECTED = "trainingActive";
    private static boolean openedInProcess;
    private final Object updateOwner = new Object();
    private boolean firstWindow;
    private boolean webFrameReady;
    private boolean webUpdateProtected = true;
    private boolean trainingUpdateProtected = true;
    private SharedPreferences updateProtection;
    private long splashDeadline;
    private DailyUpdates dailyUpdates;
    private Object pendingBack;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        SplashScreen splash = SplashScreen.installSplashScreen(this);
        firstWindow = !openedInProcess;
        openedInProcess = true;
        splashDeadline = SystemClock.uptimeMillis() + 1_500;
        splash.setKeepOnScreenCondition(() -> firstWindow && !webFrameReady && SystemClock.uptimeMillis() < splashDeadline);
        splash.setOnExitAnimationListener(SplashScreenViewProvider::remove);
        registerPlugin(BrandLaunchPlugin.class);
        registerPlugin(WechatPayPlugin.class);
        registerPlugin(FitnessPlanClipboardPlugin.class);
        registerPlugin(FitnessPlanScreenshotPlugin.class);
        registerPlugin(FitnessUpdatesPlugin.class);
        registerPlugin(FitnessWorkoutOverlayPlugin.class);
        registerPlugin(FitnessRestReminderPlugin.class);
        registerPlugin(FitnessRunPlugin.class);
        super.onCreate(savedInstanceState);
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                handleWebBack();
            }
        });
    }

    @Override
    protected void load() {
        if ("release".equals(BuildConfig.BUILD_TYPE) && !BuildConfig.DEBUG) {
            config = CapConfig.loadDefault(this);
            // Release bundles use the single verified source managed by FitnessUpdates.
            registerPlugin(FixedWebViewPlugin.class);
            getSharedPreferences(WebView.WEBVIEW_PREFS_NAME, MODE_PRIVATE).edit().remove(WebView.CAP_SERVER_PATH).apply();
            if (BuildConfig.DAILY_UPDATES && usesInstalledOrigin()) {
                dailyUpdates = DailyUpdates.open(this);
                if (dailyUpdates != null) {
                    updateProtection = getSharedPreferences(UPDATE_PROTECTION, MODE_PRIVATE);
                    trainingUpdateProtected = updateProtection.getBoolean(TRAINING_UPDATE_PROTECTED, true);
                }
                File site = dailyUpdates == null ? null : dailyUpdates.openActivity(updateOwner);
                if (site != null) bridgeBuilder.setServerPath(new ServerPath(ServerPath.PathType.BASE_PATH, site.getAbsolutePath()));
            }
        }
        super.load();
    }

    private boolean usesInstalledOrigin() {
        String[] navigation = config.getAllowNavigation();
        String startPath = config.getStartPath();
        return config.getServerUrl() == null && "https".equals(config.getAndroidScheme()) && "localhost".equals(config.getHostname())
            && (startPath == null || startPath.isEmpty() || "/".equals(startPath)) && (navigation == null || navigation.length == 0);
    }

    public DailyUpdates getDailyUpdates() {
        return dailyUpdates;
    }

    public Object getUpdateOwner() {
        return updateOwner;
    }

    public void setWebUpdateProtected(boolean blocked, boolean trainingActive) {
        webUpdateProtected = blocked;
        if (trainingActive != trainingUpdateProtected) {
            trainingUpdateProtected = trainingActive;
            updateProtection.edit().putBoolean(TRAINING_UPDATE_PROTECTED, trainingActive).apply();
        }
    }

    public void awaitWebUpdateProtection() {
        webUpdateProtected = true;
    }

    public boolean isWebUpdateAllowed() {
        return !webUpdateProtected;
    }

    public boolean isTrainingUpdateProtected() {
        return trainingUpdateProtected;
    }

    @Override
    public void onWindowFocusChanged(boolean focused) {
        super.onWindowFocusChanged(focused);
        if (!focused) return;
        FitnessUpdatesPlugin updates = updatesPlugin();
        if (updates != null) updates.windowFocused();
    }

    private FitnessUpdatesPlugin updatesPlugin() {
        if (dailyUpdates == null || bridge == null) return null;
        PluginHandle handle = bridge.getPlugin("FitnessUpdates");
        return handle != null && handle.getInstance() instanceof FitnessUpdatesPlugin updates ? updates : null;
    }

    private void handleWebBack() {
        if (bridge == null || pendingBack != null || isFinishing() || isDestroyed()) return;
        android.webkit.WebView page = bridge.getWebView();
        if (!isAppPage(page)) {
            navigateBack(page);
            return;
        }
        Object request = new Object();
        pendingBack = request;
        page.postDelayed(() -> finishWebBack(request, page, false), 350);
        page.evaluateJavascript("""
            (() => {
                const panel = document.querySelector('dialog[open] [data-fitness-update-panel]');
                if (document.visibilityState !== 'visible' || !panel || !panel.getClientRects().length) return false;
                return !panel.closest('dialog').dispatchEvent(new Event('cancel', { cancelable: true }));
            })()
            """, result -> finishWebBack(request, page, "true".equals(result)));
    }

    private boolean isAppPage(android.webkit.WebView page) {
        String address = page.getUrl();
        if (address == null) return false;
        Uri document = Uri.parse(address);
        Uri origin = Uri.parse(bridge.getLocalUrl());
        return Objects.equals(document.getScheme(), origin.getScheme())
            && Objects.equals(document.getHost(), origin.getHost()) && document.getPort() == origin.getPort();
    }

    private void finishWebBack(Object request, android.webkit.WebView page, boolean handled) {
        if (pendingBack != request) return;
        pendingBack = null;
        if (!handled && !isFinishing() && !isDestroyed() && hasWindowFocus()) navigateBack(page);
    }

    private void navigateBack(android.webkit.WebView page) {
        if (page.canGoBack()) page.goBack();
        else moveTaskToBack(true);
    }

    public boolean presentBrandFrame() {
        boolean animate = firstWindow && !webFrameReady;
        webFrameReady = true;
        return animate && (Build.VERSION.SDK_INT < 26 || ValueAnimator.areAnimatorsEnabled());
    }
}
