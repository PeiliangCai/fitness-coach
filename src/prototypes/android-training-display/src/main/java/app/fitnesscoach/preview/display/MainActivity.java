package app.fitnesscoach.preview.display;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.res.ColorStateList;
import android.graphics.Insets;
import android.graphics.Typeface;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.provider.Settings;
import android.text.SpannableString;
import android.text.Spanned;
import android.text.style.StyleSpan;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.TextView;

import app.fitnesscoach.preview.display.session.PreviewService;
import app.fitnesscoach.preview.display.session.PreviewSession;
import app.fitnesscoach.preview.display.session.PreviewSession.Mode;
import app.fitnesscoach.preview.display.session.PreviewSession.Phase;
import app.fitnesscoach.preview.display.surfaces.PreviewNotifications;
import app.fitnesscoach.preview.display.ui.TrainingCard;

import static app.fitnesscoach.preview.display.ui.PreviewViews.*;

public final class MainActivity extends Activity {
    private static final int NOTIFICATION_REQUEST = 1;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable refresh = new Runnable() {
        @Override
        public void run() {
            render();
            handler.postDelayed(this, 250);
        }
    };

    private Mode mode = Mode.OVERLAY;
    private boolean access;
    private boolean askedForNotifications;
    private TrainingCard card;
    private TextView permissionHint;
    private Button permissionButton;
    private Button trainingButton;
    private Button restButton;
    private TextView instruction;
    private LinearLayout activeActions;

    public static Intent openIntent(Context context) {
        return new Intent(context, MainActivity.class).setFlags(
                Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    }

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        if (state != null) {
            mode = state.getBoolean("overlay") ? Mode.OVERLAY : Mode.NOTIFICATION;
            askedForNotifications = state.getBoolean("askedForNotifications");
        } else if (PreviewService.currentSession() != null) {
            mode = PreviewService.currentSession().mode;
        }
        buildView();
    }

    private void buildView() {
        ScrollView scroll = new ScrollView(this);
        scroll.setBackgroundColor(BACKGROUND);
        scroll.setFillViewport(true);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        int gutter = dp(this, getResources().getConfiguration().screenWidthDp >= 600 ? 48 : 20);
        content.setPadding(gutter, dp(this, 20), gutter, dp(this, 24));
        scroll.addView(content);
        setContentView(scroll);
        applySystemBarInsets(scroll);

        TextView title = text(this, "训练显示对比", 30, INK, true);
        if (Build.VERSION.SDK_INT >= 28) {
            title.setAccessibilityHeading(true);
        }
        content.addView(title, fullWidth(this, 0));
        content.addView(text(this, "用同一条模拟训练体验两种 Android 显示方式。", 15, MUTED, false),
                fullWidth(this, 6));
        content.addView(text(this, "显示方式", 16, INK, true), fullWidth(this, 20));
        content.addView(buildModeChoices(), fullWidth(this, 8));

        card = new TrainingCard(this, false);
        content.addView(card, fullWidth(this, 16));

        permissionHint = text(this, "", 14, MUTED, false);
        content.addView(permissionHint, fullWidth(this, 12));
        permissionButton = button(this, "", false, false);
        permissionButton.setOnClickListener(view -> requestModeAccess());
        content.addView(permissionButton, fullWidth(this, 8));

        LinearLayout phases = new LinearLayout(this);
        trainingButton = addAction(phases, "开始实练演示", true, 0, () -> begin(Phase.TRAINING));
        restButton = addAction(phases, "开始 45 秒休息", false, 8, () -> begin(Phase.REST));
        content.addView(phases, fullWidth(this, 16));

        instruction = text(this, "", 14, MUTED, false);
        instruction.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        content.addView(instruction, fullWidth(this, 8));

        activeActions = new LinearLayout(this);
        addAction(activeActions, "返回桌面看效果", false, 0, this::openHome);
        addAction(activeActions, "结束演示", false, 8, () -> {
            PreviewService.end(this);
            render();
        });
        content.addView(activeActions, fullWidth(this, 12));
    }

    private void applySystemBarInsets(ScrollView scroll) {
        if (Build.VERSION.SDK_INT < 30) {
            return;
        }
        getWindow().setDecorFitsSystemWindows(false);
        scroll.setOnApplyWindowInsetsListener((view, insets) -> {
            Insets safe = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            view.setPadding(safe.left, safe.top, safe.right, safe.bottom);
            return WindowInsets.CONSUMED;
        });
        scroll.requestApplyInsets();
        WindowInsetsController controller = getWindow().getInsetsController();
        if (controller != null) {
            int lightBars = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                    | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            controller.setSystemBarsAppearance(lightBars, lightBars);
        }
    }

    private RadioGroup buildModeChoices() {
        RadioGroup choices = new RadioGroup(this);
        choices.setBackground(panel(this, PAPER, 16, BORDER));
        int pad = dp(this, 8);
        choices.setPadding(pad, pad, pad, pad);
        RadioButton overlay = modeChoice("跨应用小窗", "浮在其他应用上方，可拖动");
        RadioButton notifications = modeChoice("通知栏计时", "下拉系统通知栏查看，静音更新");
        choices.addView(overlay);
        choices.addView(notifications);
        choices.check(mode == Mode.OVERLAY ? overlay.getId() : notifications.getId());
        choices.setOnCheckedChangeListener((group, id) -> {
            Mode requested = id == overlay.getId() ? Mode.OVERLAY : Mode.NOTIFICATION;
            if (mode != requested) {
                PreviewService.end(this);
                mode = requested;
                checkAccess();
            }
        });
        return choices;
    }

    private RadioButton modeChoice(String title, String description) {
        RadioButton choice = new RadioButton(this);
        choice.setId(View.generateViewId());
        SpannableString label = new SpannableString(title + "\n" + description);
        label.setSpan(new StyleSpan(Typeface.BOLD), 0, title.length(), Spanned.SPAN_EXCLUSIVE_EXCLUSIVE);
        choice.setText(label);
        choice.setTextSize(15);
        choice.setTextColor(INK);
        choice.setButtonTintList(new ColorStateList(
                new int[][]{{android.R.attr.state_checked}, {}}, new int[]{ACTION, MUTED}));
        choice.setMinHeight(dp(this, 56));
        choice.setPadding(dp(this, 8), dp(this, 8), dp(this, 8), dp(this, 8));
        choice.setLayoutParams(new RadioGroup.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        return choice;
    }

    private Button addAction(LinearLayout row, String label, boolean primary, int gap, Runnable action) {
        Button control = button(this, label, primary, false);
        control.setOnClickListener(view -> action.run());
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1);
        params.setMarginStart(dp(this, gap));
        row.addView(control, params);
        return control;
    }

    private void begin(Phase phase) {
        checkAccess();
        if (access) {
            PreviewService.begin(this, mode, phase);
        }
        render();
    }

    private void checkAccess() {
        access = PreviewService.hasAccess(this, mode);
        boolean overlay = mode == Mode.OVERLAY;
        permissionHint.setText(overlay
                ? "在系统设置中允许“训练显示对比”显示在其他应用上层。"
                : "允许“训练显示对比”发送通知后，计时才会出现在通知栏。");
        permissionButton.setText(overlay ? "开启悬浮窗权限" : "开启通知权限");
        render();
    }

    private void requestModeAccess() {
        if (mode == Mode.OVERLAY) {
            openSettings(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + getPackageName())));
        } else if (Build.VERSION.SDK_INT >= 33 && !askedForNotifications
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            askedForNotifications = true;
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, NOTIFICATION_REQUEST);
        } else if (PreviewNotifications.timerChannelBlocked(this)) {
            openSettings(new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())
                    .putExtra(Settings.EXTRA_CHANNEL_ID, PreviewNotifications.TIMER_CHANNEL));
        } else {
            openSettings(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
        }
    }

    private void openSettings(Intent settings) {
        try {
            startActivity(settings);
        } catch (ActivityNotFoundException missingPage) {
            startActivity(new Intent(Settings.ACTION_SETTINGS));
        }
    }

    private void openHome() {
        Intent home = new Intent(Intent.ACTION_MAIN)
                .addCategory(Intent.CATEGORY_HOME)
                .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(home);
        } catch (ActivityNotFoundException missingLauncher) {
            moveTaskToBack(true);
        }
    }

    private void render() {
        PreviewSession session = PreviewService.currentSession();
        if (session != null && session.mode != mode) {
            session = null;
        }
        long now = SystemClock.elapsedRealtime();
        Phase phase = session == null ? Phase.READY : session.phaseAt(now);
        card.render(session, now);
        permissionButton.setVisibility(access ? View.GONE : View.VISIBLE);
        permissionHint.setVisibility(access ? View.GONE : View.VISIBLE);
        trainingButton.setEnabled(access && phase != Phase.TRAINING);
        restButton.setEnabled(access);
        String trainLabel = switch (phase) {
            case READY -> "开始实练演示";
            case TRAINING -> "实练进行中";
            default -> "继续实练";
        };
        if (!trainLabel.contentEquals(trainingButton.getText())) {
            trainingButton.setText(trainLabel);
        }
        activeActions.setVisibility(session == null ? View.GONE : View.VISIBLE);

        String message = PreviewService.failure();
        if (message == null) {
            message = session == null ? "样例数据仅用于演示。" : mode == Mode.OVERLAY
                    ? "回到桌面或打开其他应用，再拖动小窗顶部试试。"
                    : "回到桌面或打开其他应用，再下拉系统通知栏查看。";
        }
        if (!message.contentEquals(instruction.getText())) {
            instruction.setText(message);
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        PreviewService.setActivityVisible(true);
    }

    @Override
    protected void onResume() {
        super.onResume();
        checkAccess();
        handler.post(refresh);
    }

    @Override
    protected void onPause() {
        handler.removeCallbacks(refresh);
        super.onPause();
    }

    @Override
    protected void onStop() {
        PreviewService.setActivityVisible(false);
        super.onStop();
    }

    @Override
    protected void onSaveInstanceState(Bundle state) {
        state.putBoolean("overlay", mode == Mode.OVERLAY);
        state.putBoolean("askedForNotifications", askedForNotifications);
        super.onSaveInstanceState(state);
    }

    @Override
    public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == NOTIFICATION_REQUEST) {
            checkAccess();
        }
    }
}
