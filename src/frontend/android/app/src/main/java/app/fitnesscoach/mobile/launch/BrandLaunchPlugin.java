package app.fitnesscoach.mobile.launch;

import android.webkit.WebView;
import app.fitnesscoach.mobile.MainActivity;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

@CapacitorPlugin(name = "BrandLaunch")
public final class BrandLaunchPlugin extends Plugin {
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
}
