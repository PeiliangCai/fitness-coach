package app.fitnesscoach.preview.display.ui;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.graphics.drawable.StateListDrawable;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

public final class PreviewViews {
    public static final int BACKGROUND = 0xfff6f3ed;
    public static final int INK = 0xff23262b;
    public static final int MUTED = 0xff565c64;
    public static final int PAPER = Color.WHITE;
    public static final int BORDER = 0xffddd8cf;
    public static final int ACTION = 0xffa53719;
    public static final int HIGHLIGHT = 0xffffeee2;
    public static final int CARD = 0xff25282d;
    public static final int CARD_TEXT = 0xfffaf8f4;
    public static final int CARD_MUTED = 0xffd5d2ca;
    public static final int CARD_ACTIVE = 0xffffbc91;
    public static final int CARD_READY = 0xffbcdfbb;

    private PreviewViews() {}

    public static int dp(Context context, int value) {
        return Math.round(value * context.getResources().getDisplayMetrics().density);
    }

    public static GradientDrawable panel(Context context, int color, int radius, int outline) {
        GradientDrawable background = new GradientDrawable();
        background.setColor(color);
        background.setCornerRadius(dp(context, radius));
        if (outline != 0) {
            background.setStroke(dp(context, 1), outline);
        }
        return background;
    }

    public static TextView text(Context context, String body, int size, int color, boolean bold) {
        TextView text = new TextView(context);
        text.setText(body);
        text.setTextColor(color);
        text.setTextSize(size);
        text.setLineSpacing(dp(context, 2), 1f);
        if (bold) {
            text.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        }
        return text;
    }

    public static Button button(Context context, String label, boolean primary, boolean onDark) {
        Button button = new Button(context);
        button.setText(label);
        button.setAllCaps(false);
        button.setTextSize(15);
        button.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        button.setMinimumWidth(0);
        button.setMinWidth(0);
        button.setMinHeight(dp(context, 48));
        button.setMinimumHeight(dp(context, 48));
        button.setPadding(dp(context, 12), dp(context, 6), dp(context, 12), dp(context, 6));
        button.setStateListAnimator(null);

        int foreground = primary ? PAPER : onDark ? CARD_TEXT : INK;
        int background = primary ? ACTION : onDark ? 0xff393e45 : PAPER;
        int outline = onDark ? 0xff62666c : BORDER;
        StateListDrawable surfaces = new StateListDrawable();
        surfaces.addState(new int[]{-android.R.attr.state_enabled}, panel(context, BORDER, 12, 0));
        surfaces.addState(new int[]{android.R.attr.state_focused},
                panel(context, background, 12, onDark ? CARD_READY : INK));
        surfaces.addState(new int[]{}, panel(context, background, 12, primary ? 0 : outline));
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(
                primary || onDark ? 0x40ffffff : 0x22000000), surfaces, null));
        button.setTextColor(new ColorStateList(
                new int[][]{{-android.R.attr.state_enabled}, {}}, new int[]{MUTED, foreground}));
        return button;
    }

    public static LinearLayout.LayoutParams fullWidth(Context context, int topMargin) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(context, topMargin);
        return params;
    }
}
