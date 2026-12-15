package app.fitnesscoach.mobile.running;

import android.Manifest;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.os.Build;
import androidx.activity.result.ActivityResultLauncher;
import androidx.activity.result.contract.ActivityResultContracts;
import androidx.core.content.ContextCompat;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;

@CapacitorPlugin(name = "FitnessRun")
public final class FitnessRunPlugin extends Plugin {
    private static final String NOTIFICATIONS_REQUESTED = "notificationsRequested";
    private final Object activity = new Object();
    private volatile boolean visible;
    private RunController controller;
    private ActivityResultLauncher<String[]> permissions;
    private PermissionRequest permissionRequest;
    private boolean permissionReturned;

    @Override
    public void load() {
        controller = RunController.get(getContext());
        permissions = getActivity().getActivityResultRegistry().register("fitness-run-permissions", getActivity(),
            new ActivityResultContracts.RequestMultiplePermissions(), result -> {
                permissionReturned = true;
                continueAfterPermissions();
            });
    }

    @PluginMethod
    public void command(PluginCall call) {
        String owner = text(call, "owner");
        String id = text(call, "id");
        String action = text(call, "action");
        if (!validKey(call, owner, id)) return;
        if (action == null) {
            RunController.reject(call, RunController.failed());
            return;
        }
        getBridge().executeOnMainThread(() -> {
            if ("prepare".equals(action) || "resume".equals(action)) {
                commandWithPermissions(new PermissionRequest(call, owner, id, action));
                return;
            }
            if (("pause".equals(action) || "clear".equals(action)) && permissionRequest != null
                && owner.equals(permissionRequest.owner()) && id.equals(permissionRequest.id())) {
                RunController.reject(permissionRequest.call(), RunController.failed());
                permissionRequest = null;
            }
            controller.command(call, owner, id, action, activity, () -> visible);
        });
    }

    @PluginMethod
    public void snapshot(PluginCall call) {
        String owner = text(call, "owner");
        if (!RunState.validOwner(owner)) {
            RunController.reject(call, RunController.failed());
            return;
        }
        Object requestedOffset = call.getData().opt("offset");
        int offset = 0;
        if (requestedOffset instanceof Number value && value.doubleValue() >= 0 && value.doubleValue() <= Integer.MAX_VALUE
            && value.doubleValue() == value.intValue()) offset = value.intValue();
        controller.snapshot(call, owner, text(call, "id"), offset);
    }

    @PluginMethod
    public void saveRoute(PluginCall call) {
        String owner = text(call, "owner");
        String id = text(call, "id");
        if (!validKey(call, owner, id)) return;
        String data = text(call, "data");
        if (data == null || data.isEmpty()) {
            RunController.reject(call, RunController.failed());
            return;
        }
        controller.saveRoute(call, owner, id, data);
    }

    @PluginMethod
    public void loadRoute(PluginCall call) {
        String owner = text(call, "owner");
        String id = text(call, "id");
        if (validKey(call, owner, id)) controller.loadRoute(call, owner, id);
    }

    @PluginMethod
    public void deleteRoute(PluginCall call) {
        String owner = text(call, "owner");
        String id = text(call, "id");
        if (validKey(call, owner, id)) controller.deleteRoute(call, owner, id);
    }

    @PluginMethod
    public void openMusicApp(PluginCall call) {
        getBridge().executeOnMainThread(() -> {
            String app = text(call, "app");
            String packageName = app == null ? null : switch (app) {
                case "kugou" -> "com.kugou.android";
                case "qq" -> "com.tencent.qqmusic";
                case "netease" -> "com.netease.cloudmusic";
                case "kuwo" -> "cn.kuwo.player";
                case "apple" -> "com.apple.android.music";
                default -> null;
            };
            if (visible && packageName != null) {
                Intent launcher = getContext().getPackageManager().getLaunchIntentForPackage(packageName);
                if (launcher != null) {
                    try {
                        getActivity().startActivity(launcher);
                        call.resolve();
                        return;
                    } catch (ActivityNotFoundException | SecurityException unavailable) {
                        // The package may have become unavailable after resolving its launcher.
                    }
                }
            }
            call.reject("暂时无法打开所选音乐应用。", "unavailable");
        });
    }

    @Override
    protected void handleOnResume() {
        visible = true;
        // The permission result can be dispatched before the Activity is resumed.
        getBridge().executeOnMainThread(this::continueAfterPermissions);
    }

    @Override
    protected void handleOnPause() {
        visible = false;
        controller.leftForeground(activity);
    }

    @Override
    protected void handleOnDestroy() {
        visible = false;
        controller.leftForeground(activity);
        permissionRequest = null;
    }

    private void commandWithPermissions(PermissionRequest request) {
        if (!visible) {
            request.call().reject("请回到跑步页面再试一次。", "unavailable");
            return;
        }
        if (permissionRequest != null) {
            RunController.reject(request.call(), RunController.busy());
            return;
        }
        ArrayList<String> needed = new ArrayList<>();
        if (!RunController.finePermission(getContext())) {
            needed.add(Manifest.permission.ACCESS_FINE_LOCATION);
            needed.add(Manifest.permission.ACCESS_COARSE_LOCATION);
        }
        SharedPreferences preferences = getContext().getSharedPreferences("fitness-run-permissions", Context.MODE_PRIVATE);
        boolean askNotifications = Build.VERSION.SDK_INT >= 33
            && ContextCompat.checkSelfPermission(getContext(), Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED
            && !preferences.getBoolean(NOTIFICATIONS_REQUESTED, false);
        if (askNotifications) needed.add(Manifest.permission.POST_NOTIFICATIONS);
        if (needed.isEmpty()) {
            dispatch(request);
            return;
        }
        permissionRequest = request;
        permissionReturned = false;
        try {
            permissions.launch(needed.toArray(new String[0]));
            if (askNotifications) preferences.edit().putBoolean(NOTIFICATIONS_REQUESTED, true).apply();
        } catch (IllegalStateException | SecurityException unavailable) {
            permissionRequest = null;
            request.call().reject("无法请求跑步权限，请在系统设置中检查定位权限。", "unavailable");
        }
    }

    private void continueAfterPermissions() {
        if (!visible || !permissionReturned || permissionRequest == null) return;
        PermissionRequest request = permissionRequest;
        permissionRequest = null;
        dispatch(request);
    }

    private void dispatch(PermissionRequest request) {
        if (!RunController.finePermission(getContext())) {
            RunController.reject(request.call(), RunController.permissionFailure(getContext()));
            return;
        }
        controller.command(request.call(), request.owner(), request.id(), request.action(), activity, () -> visible);
    }

    private static String text(PluginCall call, String key) {
        Object input = call.getData().opt(key);
        return input instanceof String value ? value : null;
    }

    private static boolean validKey(PluginCall call, String owner, String id) {
        if (RunState.validOwner(owner) && RunState.validId(id)) return true;
        RunController.reject(call, RunController.failed());
        return false;
    }

    private record PermissionRequest(PluginCall call, String owner, String id, String action) {}
}
