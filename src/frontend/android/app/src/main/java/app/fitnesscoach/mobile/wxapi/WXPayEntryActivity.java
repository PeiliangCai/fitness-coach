package app.fitnesscoach.mobile.wxapi;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import app.fitnesscoach.mobile.MainActivity;
import app.fitnesscoach.mobile.payments.WechatPayPlugin;
import com.tencent.mm.opensdk.constants.ConstantsAPI;
import com.tencent.mm.opensdk.modelbase.BaseReq;
import com.tencent.mm.opensdk.modelbase.BaseResp;
import com.tencent.mm.opensdk.modelpay.PayResp;
import com.tencent.mm.opensdk.openapi.IWXAPI;
import com.tencent.mm.opensdk.openapi.IWXAPIEventHandler;
import com.tencent.mm.opensdk.openapi.WXAPIFactory;

public final class WXPayEntryActivity extends Activity implements IWXAPIEventHandler {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        handle(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handle(intent);
    }

    private void handle(Intent intent) {
        String appId = WechatPayPlugin.appId(this);
        if (appId.isEmpty()) {
            finish();
            return;
        }
        IWXAPI api = WXAPIFactory.createWXAPI(this, appId, true);
        try {
            if (!api.handleIntent(intent, this)) finish();
        } catch (RuntimeException error) {
            finish();
        } finally {
            api.detach();
        }
    }

    @Override
    public void onReq(BaseReq request) {
        finish();
    }

    @Override
    public void onResp(BaseResp response) {
        if (response instanceof PayResp && response.getType() == ConstantsAPI.COMMAND_PAY_BY_WX) {
            PayResp payment = (PayResp) response;
            String orderId = payment.extData;
            if (orderId == null || orderId.isEmpty()) orderId = payment.transaction;
            WechatPayPlugin.publishReturn(this, orderId, payment.errCode);
            Intent main = new Intent(this, MainActivity.class);
            main.addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            startActivity(main);
        }
        finish();
    }
}
