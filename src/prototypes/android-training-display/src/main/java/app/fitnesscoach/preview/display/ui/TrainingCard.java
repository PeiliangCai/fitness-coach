package app.fitnesscoach.preview.display.ui;

import android.content.Context;
import android.graphics.Typeface;
import android.view.Gravity;
import android.view.View;
import android.widget.LinearLayout;
import android.widget.TextView;

import app.fitnesscoach.preview.display.session.PreviewSession;
import app.fitnesscoach.preview.display.session.PreviewSession.Phase;

import java.util.Locale;

import static app.fitnesscoach.preview.display.ui.PreviewViews.*;

public final class TrainingCard extends LinearLayout {
    private final LinearLayout header;
    private final TextView phaseLabel;
    private final TextView clock;
    private final TextView readyMessage;
    private Phase displayedPhase;
    private long displayedSeconds = -1;

    public TrainingCard(Context context, boolean compact) {
        super(context);
        setOrientation(VERTICAL);
        setBackground(panel(context, CARD, compact ? 16 : 20, 0));
        int inset = dp(context, compact ? 12 : 20);
        setPadding(inset, inset, inset, inset);

        header = new LinearLayout(context);
        header.setGravity(Gravity.CENTER_VERTICAL);
        phaseLabel = text(context, "", 15, CARD_MUTED, true);
        phaseLabel.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        LinearLayout.LayoutParams labelParams = new LinearLayout.LayoutParams(0, LayoutParams.WRAP_CONTENT, 1);
        labelParams.setMarginEnd(dp(context, 8));
        header.addView(phaseLabel, labelParams);

        clock = text(context, "00:00", compact ? 25 : 32, CARD_TEXT, true);
        clock.setGravity(Gravity.END);
        clock.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        header.addView(clock, new LinearLayout.LayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT));
        addView(header, fullWidth(context, 0));

        addView(text(context, PreviewSession.EXERCISE, compact ? 18 : 24, CARD_TEXT, true),
                fullWidth(context, compact ? 4 : 8));
        addView(text(context, PreviewSession.SET_DETAILS, 15, CARD_MUTED, false), fullWidth(context, 4));
        readyMessage = text(context, "可以继续训练", 14, CARD_READY, false);
        addView(readyMessage, fullWidth(context, 4));
        render(null, 0);
    }

    public View header() {
        return header;
    }

    public void render(PreviewSession session, long now) {
        Phase phase = session == null ? Phase.READY : session.phaseAt(now);
        long seconds = session == null ? 0 : session.timerSeconds(now);
        if (displayedPhase != phase) {
            displayedPhase = phase;
            phaseLabel.setText(phase == Phase.TRAINING ? "实练中 · 已练时长" : phase.label);
            phaseLabel.setTextColor(switch (phase) {
                case REST -> CARD_ACTIVE;
                case TRAINING, REST_FINISHED -> CARD_READY;
                default -> CARD_MUTED;
            });
            readyMessage.setVisibility(phase == Phase.REST_FINISHED ? VISIBLE : GONE);
        }
        if (displayedSeconds != seconds) {
            displayedSeconds = seconds;
            clock.setText(String.format(Locale.ROOT, "%02d:%02d", seconds / 60, seconds % 60));
        }
    }
}
