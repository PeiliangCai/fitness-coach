package app.fitnesscoach.mobile.payments;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import androidx.core.content.ContextCompat;
import app.fitnesscoach.mobile.R;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.tencent.mm.opensdk.modelbase.BaseResp;
import com.tencent.mm.opensdk.modelpay.PayReq;
import com.tencent.mm.opensdk.openapi.IWXAPI;
import com.tencent.mm.opensdk.openapi.WXAPIFactory;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

@CapacitorPlugin(name = "FitnessWechatPay")
public final class WechatPayPlugin extends Plugin {
    private static final String RECEIPTS = "fitness_coach_wechat_return";
    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    private final BroadcastReceiver returnListener = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            notifyListeners("paymentReturned", new JSObject());
        }
    };

    @Override
    public void load() {
        Context context = getContext();
        ContextCompat.registerReceiver(context, returnListener,
            new IntentFilter(action(context)), ContextCompat.RECEIVER_NOT_EXPORTED);
    }

    @Override
    protected void handleOnDestroy() {
        getContext().unregisterReceiver(returnListener);
        worker.shutdown();
        super.handleOnDestroy();
    }

    @PluginMethod
    public void status(PluginCall call) {
        worker.execute(() -> {
            String appId = appId(getContext());
            JSObject result = new JSObject();
            result.put("configured", !appId.isEmpty());
            result.put("installed", false);
            if (!appId.isEmpty()) {
                IWXAPI api = WXAPIFactory.createWXAPI(getContext(), appId, true);
                try {
                    result.put("installed", api.isWXAppInstalled());
                } catch (RuntimeException error) {
                    call.reject("暂时无法检测微信安装状态。", "WECHAT_OPEN_FAILED");
                    return;
                } finally {
                    api.detach();
                }
            }
            call.resolve(result);
        });
    }

    @PluginMethod
    public void open(PluginCall call) {
        String configured = appId(getContext());
        String orderId = call.getString("orderId");
        JSObject signed = call.getObject("payment");
        if (configured.isEmpty() || signed == null || !configured.equals(signed.getString("appId")) ||
            orderId == null || orderId.isEmpty()) {
            call.reject("微信支付应用配置或订单信息无效。", "PURCHASE_NOT_CONFIGURED");
            return;
        }

        PayReq request = new PayReq();
        request.appId = configured;
        request.partnerId = signed.getString("partnerId");
        request.prepayId = signed.getString("prepayId");
        request.packageValue = signed.getString("packageValue");
        request.nonceStr = signed.getString("nonceStr");
        request.timeStamp = signed.getString("timeStamp");
        request.sign = signed.getString("sign");
        request.transaction = orderId;
        request.extData = orderId;
        if (!request.checkArgs()) {
            call.reject("服务返回的微信支付参数不完整。", "WECHAT_OPEN_FAILED");
            return;
        }

        worker.execute(() -> {
            IWXAPI api = WXAPIFactory.createWXAPI(getContext(), configured, true);
            try {
                if (!api.isWXAppInstalled()) {
                    call.reject("请先安装微信，再使用微信支付。", "WECHAT_NOT_INSTALLED");
                    return;
                }
                clearReturn(getContext(), orderId);
                if (!api.registerApp(configured) || !api.sendReq(request)) {
                    call.reject("无法打开微信支付，请检查微信和安装包配置。", "WECHAT_OPEN_FAILED");
                    return;
                }
                call.resolve();
            } catch (RuntimeException error) {
                call.reject("无法打开微信支付，请稍后重试。", "WECHAT_OPEN_FAILED");
            } finally {
                api.detach();
            }
        });
    }

    @PluginMethod
    public void lastReturn(PluginCall call) {
        SharedPreferences receipts = receipts(getContext());
        JSObject result = new JSObject();
        result.put("orderId", receipts.getString("orderId", ""));
        result.put("cancelled", receipts.getBoolean("cancelled", false));
        call.resolve(result);
    }

    public static String appId(Context context) {
        return context.getString(R.string.fitness_wechat_app_id).trim();
    }

    private static String action(Context context) {
        return context.getPackageName() + ".WECHAT_PAYMENT_RETURNED";
    }

    private static SharedPreferences receipts(Context context) {
        return context.getSharedPreferences(RECEIPTS, Context.MODE_PRIVATE);
    }

    private static void clearReturn(Context context, String orderId) {
        SharedPreferences receipts = receipts(context);
        if (orderId.equals(receipts.getString("orderId", ""))) receipts.edit().clear().apply();
    }

    public static void publishReturn(Context context, String orderId, int errorCode) {
        if (orderId != null && orderId.length() <= 128) {
            receipts(context).edit().putString("orderId", orderId)
                .putBoolean("cancelled", errorCode == BaseResp.ErrCode.ERR_USER_CANCEL).apply();
        }
        context.sendBroadcast(new Intent(action(context)).setPackage(context.getPackageName()));
    }
}
