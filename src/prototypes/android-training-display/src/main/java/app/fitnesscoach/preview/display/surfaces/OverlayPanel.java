package app.fitnesscoach.preview.display.surfaces;

import android.content.Context;
import android.graphics.Insets;
import android.graphics.PixelFormat;
import android.graphics.Point;
import android.graphics.Rect;
import android.hardware.display.DisplayManager;
import android.os.Build;
import android.view.Display;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowInsets;
import android.view.WindowManager;
import android.view.WindowMetrics;
import android.widget.Button;
import android.widget.LinearLayout;

import app.fitnesscoach.preview.display.session.PreviewSession;
import app.fitnesscoach.preview.display.ui.TrainingCard;

import static app.fitnesscoach.preview.display.ui.PreviewViews.*;

public final class OverlayPanel {
    private final Context context;
    private final WindowManager windows;
    private final TrainingCard content;
    private final WindowManager.LayoutParams params;
    private boolean attached;

    public OverlayPanel(Context service, Runnable open, Runnable close) {
        context = overlayContext(service);
        windows = context.getSystemService(WindowManager.class);
        params = new WindowManager.LayoutParams(
                desiredWidth(usableArea()), WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
                PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.TOP | Gravity.LEFT;
        params.setTitle("训练显示对比小窗");
        if (Build.VERSION.SDK_INT >= 30) {
            params.setFitInsetsTypes(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
        }
        params.x = Math.max(0, usableArea().x - params.width - dp(context, 16));
        params.y = dp(context, 24);

        content = new TrainingCard(context, true);
        content.setElevation(dp(context, 8));
        content.header().setOnClickListener(view -> open.run());
        content.header().setOnTouchListener(new DragHeader());
        content.addOnLayoutChangeListener((view, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) ->
                reposition());

        LinearLayout actions = new LinearLayout(context);
        addAction(actions, "回到样机", 0, open);
        addAction(actions, "关闭小窗", 8, close);
        content.addView(actions, fullWidth(context, 8));
    }

    private static Context overlayContext(Context service) {
        if (Build.VERSION.SDK_INT >= 30) {
            Display display = service.getSystemService(DisplayManager.class).getDisplay(Display.DEFAULT_DISPLAY);
            if (display == null) {
                throw new WindowManager.InvalidDisplayException("Missing default display");
            }
            return service.createDisplayContext(display)
                    .createWindowContext(WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY, null);
        }
        return service;
    }

    private void addAction(LinearLayout actions, String label, int startMargin, Runnable callback) {
        Button button = button(context, label, false, true);
        button.setOnClickListener(view -> callback.run());
        LinearLayout.LayoutParams child = new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1);
        child.setMarginStart(dp(context, startMargin));
        actions.addView(button, child);
    }

    public boolean show(PreviewSession session, long now) {
        content.render(session, now);
        if (!attached) {
            try {
                windows.addView(content, params);
                attached = true;
                reposition();
            } catch (WindowManager.BadTokenException | WindowManager.InvalidDisplayException | SecurityException unavailable) {
                hide();
                return false;
            }
        }
        return true;
    }

    public void hide() {
        if (attached) {
            attached = false;
            if (content.isAttachedToWindow() || content.getParent() != null) {
                windows.removeViewImmediate(content);
            }
        }
    }

    public void reposition() {
        moveWithinScreen(params.x, params.y);
    }

    private void moveWithinScreen(int left, int top) {
        if (!attached) {
            return;
        }
        Point available = usableArea();
        int width = desiredWidth(available);
        int x = Math.max(0, Math.min(left, available.x - width));
        int y = Math.max(0, Math.min(top, available.y - content.getHeight()));
        if (params.width != width || params.x != x || params.y != y) {
            params.width = width;
            params.x = x;
            params.y = y;
            windows.updateViewLayout(content, params);
        }
    }

    private int desiredWidth(Point available) {
        return Math.max(1, Math.min(dp(context, 272), available.x - dp(context, 16)));
    }

    private Point usableArea() {
        if (Build.VERSION.SDK_INT >= 30) {
            WindowMetrics metrics = windows.getCurrentWindowMetrics();
            Rect bounds = metrics.getBounds();
            Insets insets = metrics.getWindowInsets().getInsetsIgnoringVisibility(
                    WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            return new Point(bounds.width() - insets.left - insets.right, bounds.height() - insets.top - insets.bottom);
        }
        Point size = new Point();
        windows.getDefaultDisplay().getSize(size);
        return size;
    }

    private final class DragHeader implements View.OnTouchListener {
        private final int dragThreshold = ViewConfiguration.get(context).getScaledTouchSlop();
        private float startX;
        private float startY;
        private int windowX;
        private int windowY;
        private boolean dragging;

        @Override
        public boolean onTouch(View view, MotionEvent event) {
            switch (event.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    startX = event.getRawX();
                    startY = event.getRawY();
                    windowX = params.x;
                    windowY = params.y;
                    dragging = false;
                    view.setPressed(true);
                    return true;
                case MotionEvent.ACTION_MOVE:
                    float dx = event.getRawX() - startX;
                    float dy = event.getRawY() - startY;
                    if (dragging || Math.hypot(dx, dy) > dragThreshold) {
                        dragging = true;
                        view.setPressed(false);
                        moveWithinScreen(windowX + Math.round(dx), windowY + Math.round(dy));
                    }
                    return true;
                case MotionEvent.ACTION_UP:
                    view.setPressed(false);
                    if (!dragging) {
                        view.performClick();
                    }
                    return true;
                case MotionEvent.ACTION_CANCEL:
                    view.setPressed(false);
                    return true;
                default:
                    return false;
            }
        }
    }
}
