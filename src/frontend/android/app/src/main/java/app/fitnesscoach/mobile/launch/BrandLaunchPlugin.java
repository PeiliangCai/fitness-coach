package app.fitnesscoach.mobile.launch;

import android.content.res.Configuration;
import android.webkit.WebView;
import app.fitnesscoach.mobile.MainActivity;
import app.fitnesscoach.mobile.R;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "BrandLaunch")
public final class BrandLaunchPlugin extends Plugin {
    private boolean pageVisible;

    @PluginMethod
    public void presentWebFrame(PluginCall call) {
        MainActivity activity = (MainActivity) getActivity();
        activity.runOnUiThread(() -> getBridge().getWebView().postVisualStateCallback(1, new WebView.VisualStateCallback() {
            @Override
            public void onComplete(long requestId) {
                JSObject result = new JSObject();
                result.put("animate", activity.presentBrandFrame());
                call.resolve(result);
            }
        }));
    }

    @PluginMethod
    public void applyPageTheme(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            pageVisible = true;
            setPageBackground();
            call.resolve();
        });
    }

    @Override
    protected void handleOnConfigurationChanged(Configuration newConfig) {
        super.handleOnConfigurationChanged(newConfig);
        if (pageVisible) setPageBackground();
    }

    private void setPageBackground() {
        // SystemBars uses the window theme on webviews that need native insets.
        getActivity().getTheme().applyStyle(R.style.PageWindow, true);
        getBridge().getWebView().setBackgroundColor(getContext().getColor(R.color.brand_page_background));
    }
}
