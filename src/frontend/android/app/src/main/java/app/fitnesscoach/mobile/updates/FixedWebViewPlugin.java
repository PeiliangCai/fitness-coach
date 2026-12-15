package app.fitnesscoach.mobile.updates;

import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.plugin.WebView;

@CapacitorPlugin(name = "WebView")
public final class FixedWebViewPlugin extends WebView {
    @Override
    @PluginMethod
    public void setServerAssetPath(PluginCall call) {
        call.reject("The installed web source is managed by FitnessUpdates");
    }

    @Override
    @PluginMethod
    public void setServerBasePath(PluginCall call) {
        call.reject("The installed web source is managed by FitnessUpdates");
    }

    @Override
    @PluginMethod
    public void persistServerBasePath(PluginCall call) {
        call.reject("The installed web source is managed by FitnessUpdates");
    }
}
