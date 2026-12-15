package app.fitnesscoach.mobile.planclipboard;

import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.os.Build;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.text.Normalizer;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

@CapacitorPlugin(name = "FitnessPlanClipboard")
public class FitnessPlanClipboardPlugin extends Plugin {
    private static final int MAX_TEXT_LENGTH = 4096;
    private static final Pattern CODE = Pattern.compile(
        "(?:^|[^A-Za-z0-9_-])([2-9A-HJ-NP-Za-hj-np-z]{10})(?=$|[^A-Za-z0-9_-])"
    );
    private static final Pattern STANDALONE = Pattern.compile("[2-9A-HJ-NP-Za-hj-np-z]{10}");
    private static final Pattern SHARE_CONTEXT = Pattern.compile(
        "修身录|训练搭档|分享码|计划码|训练码|训练计划|健身计划|\\bshare code\\b", Pattern.CASE_INSENSITIVE
    );
    private static final Pattern LINKS_AND_MAIL = Pattern.compile(
        "(?:[A-Za-z][A-Za-z0-9+.-]*://|www\\.)[^\\s，。！？；（）、]+|"
        + "[A-Za-z0-9_.+-]+@[A-Za-z0-9.-]+|[A-Za-z0-9.-]+\\.[A-Za-z]{2,}(?:[/?#][^\\s，。！？；（）、]*)?"
    );
    private static final Pattern DIGIT = Pattern.compile("[2-9]");
    private static final Pattern CODE_LABEL = Pattern.compile(
        "(?:分享码|计划码|训练码|share code)(?:\\s*(?:是|为))?[\\s=:【〔「(\"'‘“‘]*$", Pattern.CASE_INSENSITIVE
    );
    private long checkedTimestamp = -1;

    @PluginMethod
    public void readPlanCode(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            JSObject result = new JSObject();
            if (!getActivity().hasWindowFocus()) {
                call.resolve(result);
                return;
            }
            ClipboardManager clipboard = getContext().getSystemService(ClipboardManager.class);
            try {
                ClipDescription description = clipboard == null ? null : clipboard.getPrimaryClipDescription();
                long timestamp = description != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? description.getTimestamp() : 0;
                if (Boolean.TRUE.equals(call.getBoolean("userInitiated")) || timestamp == 0 || timestamp != checkedTimestamp) {
                    checkedTimestamp = timestamp;
                    result.put("checked", true);
                    if (description != null && description.hasMimeType(ClipDescription.MIMETYPE_TEXT_PLAIN)) {
                        ClipData clip = clipboard.getPrimaryClip();
                        if (clip != null && clip.getItemCount() == 1) identify(clip.getItemAt(0).getText(), result);
                    }
                }
            } catch (SecurityException error) {
                result.put("blocked", true);
            }
            call.resolve(result);
        });
    }

    private static void identify(CharSequence text, JSObject result) {
        if (text == null || text.length() > MAX_TEXT_LENGTH) return;
        String normalized = Normalizer.normalize(text, Normalizer.Form.NFKC).trim();
        if (STANDALONE.matcher(normalized).matches()) {
            result.put("code", normalized.toUpperCase(Locale.ROOT));
            return;
        }
        String content = LINKS_AND_MAIL.matcher(normalized).replaceAll(" ");
        if (!SHARE_CONTEXT.matcher(content).find()) return;
        Matcher matches = CODE.matcher(content);
        String code = null;
        while (matches.find()) {
            String captured = matches.group(1);
            String candidate = captured.toUpperCase(Locale.ROOT);
            if (!DIGIT.matcher(captured).find() && !captured.equals(candidate)
                && !CODE_LABEL.matcher(content.substring(0, matches.start(1))).find()) continue;
            if (code != null && !code.equals(candidate)) {
                result.put("ambiguous", true);
                return;
            }
            code = candidate;
        }
        if (code != null) result.put("code", code);
    }
}
