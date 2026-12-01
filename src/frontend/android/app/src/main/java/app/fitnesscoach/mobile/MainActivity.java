package app.fitnesscoach.mobile;

import android.animation.ValueAnimator;
import android.os.Build;
import android.os.Bundle;
import android.os.SystemClock;
import androidx.core.splashscreen.SplashScreen;
import androidx.core.splashscreen.SplashScreenViewProvider;
import app.fitnesscoach.mobile.launch.BrandLaunchPlugin;
import app.fitnesscoach.mobile.payments.WechatPayPlugin;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    private static boolean openedInProcess;
    private boolean firstWindow;
    private boolean webFrameReady;
    private long splashDeadline;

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
        super.onCreate(savedInstanceState);
    }

    public boolean presentBrandFrame() {
        boolean animate = firstWindow && !webFrameReady && SystemClock.uptimeMillis() < splashDeadline;
        webFrameReady = true;
        return animate && (Build.VERSION.SDK_INT < 26 || ValueAnimator.areAnimatorsEnabled());
    }
}
