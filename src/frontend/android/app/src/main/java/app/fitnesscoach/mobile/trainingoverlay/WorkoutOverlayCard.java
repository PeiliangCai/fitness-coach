package app.fitnesscoach.mobile.trainingoverlay;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.text.TextUtils;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;
import app.fitnesscoach.mobile.R;
import java.math.BigDecimal;
import java.util.Locale;
import java.util.StringJoiner;

final class WorkoutOverlayCard extends LinearLayout {
    private static final int CARD = 0xff25282d;
    private static final int TEXT = 0xfffaf8f4;
    private static final int MUTED = 0xffd5d2ca;
    private static final int ACTIVE = 0xffffbc91;
    private static final int READY = 0xffbcdfbb;
    private final LinearLayout header;
    private final TextView phase;
    private final TextView clock;
    private final TextView exercise;
    private final TextView details;
    private final TextView readyMessage;
    private WorkoutOverlayState.Session displayedSession;
    private WorkoutOverlayState.DisplayPhase displayedPhase;
    private long displayedSeconds = -1;

    WorkoutOverlayCard(Context context, Runnable open, Runnable dismiss) {
        super(context);
        setOrientation(VERTICAL);
        setBackground(panel(CARD, 16));
        setElevation(dp(context, 8));
        int inset = dp(context, 12);
        setPadding(inset, inset, inset, inset);

        header = new LinearLayout(context);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setMinimumHeight(dp(context, 48));
        header.setOnClickListener(view -> open.run());
        phase = line(15, MUTED, true);
        phase.setAccessibilityLiveRegion(ACCESSIBILITY_LIVE_REGION_POLITE);
        LayoutParams label = new LayoutParams(0, LayoutParams.WRAP_CONTENT, 1);
        label.setMarginEnd(dp(context, 8));
        header.addView(phase, label);

        clock = line(25, TEXT, true);
        clock.setGravity(Gravity.END);
        clock.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        header.addView(clock, new LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT));
        addRow(header, 0);

        exercise = line(18, TEXT, true);
        details = line(15, MUTED, false);
        details.setSingleLine(false);
        details.setMaxLines(2);
        readyMessage = line(14, READY, false);
        readyMessage.setText(R.string.workout_overlay_ready_message);
        addRow(exercise, 4);
        addRow(details, 4);
        addRow(readyMessage, 4);

        LinearLayout actions = new LinearLayout(context);
        addAction(actions, R.string.workout_overlay_open, 0, open);
        addAction(actions, R.string.workout_overlay_dismiss, 8, dismiss);
        addRow(actions, 8);
    }

    LinearLayout header() {
        return header;
    }

    void render(WorkoutOverlayState.Presentation presentation) {
        WorkoutOverlayState.Session session = presentation.session();
        if (!session.equals(displayedSession)) {
            displayedSession = session;
            exercise.setText(session.exerciseName());
            details.setText(setDetails(session));
        }
        if (displayedPhase != presentation.phase()) {
            displayedPhase = presentation.phase();
            phase.setText(switch (displayedPhase) {
                case SET -> R.string.workout_overlay_phase_set;
                case REST -> R.string.workout_overlay_phase_rest;
                case REST_FINISHED -> R.string.workout_overlay_phase_ready;
            });
            phase.setTextColor(displayedPhase == WorkoutOverlayState.DisplayPhase.REST ? ACTIVE : READY);
            readyMessage.setVisibility(displayedPhase == WorkoutOverlayState.DisplayPhase.REST_FINISHED ? VISIBLE : GONE);
        }
        if (displayedSeconds != presentation.seconds()) {
            displayedSeconds = presentation.seconds();
            clock.setText(formatTime(displayedSeconds));
        }
    }

    static int dp(Context context, int value) {
        return Math.round(value * context.getResources().getDisplayMetrics().density);
    }

    private static String formatTime(long seconds) {
        return seconds < 3600 ? String.format(Locale.ROOT, "%02d:%02d", seconds / 60, seconds % 60)
            : String.format(Locale.ROOT, "%d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60);
    }

    private String setDetails(WorkoutOverlayState.Session session) {
        Context context = getContext();
        StringJoiner text = new StringJoiner(" · ");
        text.add(session.targetSets() == null ? context.getString(R.string.workout_overlay_set_number, session.setNumber())
            : context.getString(R.string.workout_overlay_set_target, session.setNumber(), session.targetSets()));
        if (session.weightKg() != null) {
            String weight = BigDecimal.valueOf(session.weightKg()).stripTrailingZeros().toPlainString();
            text.add(context.getString(R.string.workout_overlay_weight, weight));
        }
        if (session.reps() != null) {
            text.add(context.getString(R.string.workout_overlay_reps, session.reps()));
        } else if (session.repsMin() != null && session.repsMax() != null && session.repsMin() < session.repsMax()) {
            text.add(context.getString(R.string.workout_overlay_rep_range, session.repsMin(), session.repsMax()));
        }
        return text.toString();
    }

    private TextView line(int size, int color, boolean bold) {
        TextView text = new TextView(getContext());
        text.setTextSize(size);
        text.setTextColor(color);
        text.setSingleLine(true);
        text.setEllipsize(TextUtils.TruncateAt.END);
        if (bold) text.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return text;
    }

    private void addRow(View view, int marginTop) {
        LayoutParams params = new LayoutParams(LayoutParams.MATCH_PARENT, LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(getContext(), marginTop);
        addView(view, params);
    }

    private void addAction(LinearLayout actions, int label, int marginStart, Runnable action) {
        Context context = getContext();
        Button button = new Button(context);
        button.setText(label);
        button.setAllCaps(false);
        button.setSingleLine(true);
        button.setEllipsize(TextUtils.TruncateAt.END);
        button.setTextColor(TEXT);
        button.setTextSize(15);
        button.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        button.setMinimumWidth(0);
        button.setMinWidth(0);
        button.setMinHeight(dp(context, 48));
        button.setMinimumHeight(dp(context, 48));
        button.setPadding(dp(context, 6), dp(context, 6), dp(context, 6), dp(context, 6));
        button.setStateListAnimator(null);
        GradientDrawable surface = panel(0xff393e45, 12);
        surface.setStroke(dp(context, 1), 0xff62666c);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(0x40ffffff), surface, null));
        button.setOnClickListener(view -> action.run());
        LayoutParams params = new LayoutParams(0, LayoutParams.WRAP_CONTENT, 1);
        params.setMarginStart(dp(context, marginStart));
        actions.addView(button, params);
    }

    private GradientDrawable panel(int color, int radius) {
        GradientDrawable background = new GradientDrawable();
        background.setColor(color);
        background.setCornerRadius(dp(getContext(), radius));
        return background;
    }
}
