package app.fitnesscoach.mobile.planscreenshot;

import android.app.Activity;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.res.AssetFileDescriptor;
import android.net.Uri;
import androidx.activity.result.ActivityResult;
import androidx.activity.result.PickVisualMediaRequest;
import androidx.activity.result.contract.ActivityResultContracts;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.IOException;
import java.util.concurrent.CancellationException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicReference;

@CapacitorPlugin(name = "FitnessPlanScreenshot")
public final class FitnessPlanScreenshotPlugin extends Plugin {
    private static final long MAX_FILE_BYTES = 32L * 1024 * 1024;
    private final AtomicReference<PluginCall> activeCall = new AtomicReference<>();
    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    @PluginMethod
    public void choose(PluginCall call) {
        if (!activeCall.compareAndSet(null, call)) {
            call.reject("正在读取截图。", "OCR_BUSY");
            return;
        }
        try {
            PickVisualMediaRequest request = new PickVisualMediaRequest.Builder()
                .setMediaType(ActivityResultContracts.PickVisualMedia.ImageOnly.INSTANCE)
                .build();
            Intent intent = new ActivityResultContracts.PickVisualMedia().createIntent(getContext(), request);
            startActivityForResult(call, intent, "photoSelected");
        } catch (RuntimeException error) {
            reject(call, "无法打开系统相册。", "PICKER_UNAVAILABLE");
        }
    }

    @PluginMethod
    public void cancel(PluginCall call) {
        PluginCall previous = activeCall.getAndSet(null);
        if (previous != null) previous.resolve(new JSObject().put("cancelled", true));
        call.resolve();
    }

    @ActivityCallback
    private void photoSelected(PluginCall call, ActivityResult result) {
        if (call == null || activeCall.get() != call) return;
        Uri photo = result.getData() == null ? null : result.getData().getData();
        if (result.getResultCode() != Activity.RESULT_OK || photo == null) {
            resolve(call, new JSObject().put("cancelled", true));
            return;
        }
        ContentResolver resolver = getContext().getApplicationContext().getContentResolver();
        worker.execute(() -> {
            try {
                if (activeCall.get() != call) return;
                try (AssetFileDescriptor file = resolver.openAssetFileDescriptor(photo, "r")) {
                    if (file != null && file.getLength() > MAX_FILE_BYTES) throw new ScreenshotText.ImageTooLarge();
                }
                resolve(call, new JSObject().put("tiles", ScreenshotText.recognize(resolver, photo, () -> activeCall.get() != call)));
            } catch (CancellationException ignored) {
                // The cancel method already completed this call.
            } catch (ScreenshotText.ImageTooLarge error) {
                reject(call, "截图过长或文件过大。", "IMAGE_TOO_LARGE");
            } catch (IOException | SecurityException error) {
                reject(call, "无法读取所选图片。", "IMAGE_UNREADABLE");
            } catch (RuntimeException | java.util.concurrent.ExecutionException error) {
                reject(call, "设备未能完成文字识别。", "OCR_FAILED");
            } catch (InterruptedException error) {
                Thread.currentThread().interrupt();
                reject(call, "文字识别已中断。", "OCR_FAILED");
            }
        });
    }

    private void resolve(PluginCall call, JSObject value) {
        if (activeCall.compareAndSet(call, null)) call.resolve(value);
    }

    private void reject(PluginCall call, String message, String code) {
        if (activeCall.compareAndSet(call, null)) call.reject(message, code);
    }

    @Override
    protected void handleOnDestroy() {
        activeCall.set(null);
        worker.shutdown();
        super.handleOnDestroy();
    }
}
