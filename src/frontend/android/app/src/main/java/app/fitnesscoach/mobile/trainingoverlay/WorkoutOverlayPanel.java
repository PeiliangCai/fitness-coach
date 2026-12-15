package app.fitnesscoach.mobile.trainingoverlay;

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
import app.fitnesscoach.mobile.R;

import static app.fitnesscoach.mobile.trainingoverlay.WorkoutOverlayCard.dp;

final class WorkoutOverlayPanel {
    private final Context context;
    private final WindowManager windows;
    private final WorkoutOverlayCard content;
    private final WindowManager.LayoutParams params;
    private boolean attached;

    WorkoutOverlayPanel(Context service, Runnable open, Runnable dismiss) {
        int type = windowType(Build.VERSION.SDK_INT);
        context = windowContext(service, type);
        windows = context.getSystemService(WindowManager.class);
        Point available = usableArea();
        params = new WindowManager.LayoutParams(desiredWidth(available), WindowManager.LayoutParams.WRAP_CONTENT, type,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                | WindowManager.LayoutParams.FLAG_ALT_FOCUSABLE_IM, PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.TOP | Gravity.LEFT;
        params.setTitle(context.getString(R.string.workout_overlay_title));
        if (Build.VERSION.SDK_INT >= 30) {
            params.setFitInsetsTypes(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
            params.setFitInsetsIgnoringVisibility(true);
        }
        params.x = Math.max(0, available.x - params.width - dp(context, 16));
        params.y = dp(context, 24);

        content = new WorkoutOverlayCard(context, open, dismiss);
        content.header().setOnTouchListener(new DragHeader());
        content.addOnLayoutChangeListener((view, left, top, right, bottom, oldLeft, oldTop, oldRight, oldBottom) ->
            moveWithinScreen(params.x, params.y));
    }

    static int windowType(int sdk) {
        return sdk >= 26 ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY : WindowManager.LayoutParams.TYPE_PHONE;
    }

    private static Context windowContext(Context service, int type) {
        if (Build.VERSION.SDK_INT < 30) return service;
        Display display = service.getSystemService(DisplayManager.class).getDisplay(Display.DEFAULT_DISPLAY);
        if (display == null) throw new WindowManager.InvalidDisplayException("Missing default display");
        return service.createDisplayContext(display).createWindowContext(type, null);
    }

    boolean show(WorkoutOverlayState.Presentation presentation) {
        content.render(presentation);
        if (!attached) {
            try {
                windows.addView(content, params);
                attached = true;
            } catch (WindowManager.BadTokenException | WindowManager.InvalidDisplayException | SecurityException unavailable) {
                return false;
            }
        }
        moveWithinScreen(params.x, params.y);
        return attached;
    }

    void hide() {
        if (!attached) return;
        attached = false;
        if (content.getParent() == null) return;
        try {
            windows.removeViewImmediate(content);
        } catch (IllegalArgumentException alreadyRemoved) {
            // WindowManager can remove the view itself when overlay permission changes.
        }
    }

    private void moveWithinScreen(int left, int top) {
        if (!attached) return;
        Point available = usableArea();
        int width = desiredWidth(available);
        if (content.getHeight() == 0 || width != params.width) {
            content.measure(View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
                View.MeasureSpec.makeMeasureSpec(available.y, View.MeasureSpec.AT_MOST));
        }
        int x = Math.max(0, Math.min(left, available.x - width));
        int y = Math.max(0, Math.min(top, available.y - content.getMeasuredHeight()));
        if (params.width == width && params.x == x && params.y == y) return;
        params.width = width;
        params.x = x;
        params.y = y;
        try {
            windows.updateViewLayout(content, params);
        } catch (IllegalArgumentException | WindowManager.BadTokenException | SecurityException unavailable) {
            hide();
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
            return new Point(Math.max(1, bounds.width() - insets.left - insets.right),
                Math.max(1, bounds.height() - insets.top - insets.bottom));
        }
        Point result = new Point();
        windows.getDefaultDisplay().getSize(result);
        return result;
    }

    private final class DragHeader implements View.OnTouchListener {
        private final int threshold = ViewConfiguration.get(context).getScaledTouchSlop();
        private float startX;
        private float startY;
        private int windowX;
        private int windowY;
        private boolean dragging;
        private boolean multiplePointers;

        @Override
        public boolean onTouch(View view, MotionEvent event) {
            switch (event.getActionMasked()) {
                case MotionEvent.ACTION_DOWN:
                    startX = event.getRawX();
                    startY = event.getRawY();
                    windowX = params.x;
                    windowY = params.y;
                    dragging = false;
                    multiplePointers = false;
                    view.setPressed(true);
                    return true;
                case MotionEvent.ACTION_POINTER_DOWN:
                    multiplePointers = true;
                    view.setPressed(false);
                    return true;
                case MotionEvent.ACTION_MOVE:
                    if (multiplePointers) return true;
                    float dx = event.getRawX() - startX;
                    float dy = event.getRawY() - startY;
                    if (dragging || Math.hypot(dx, dy) > threshold) {
                        dragging = true;
                        view.setPressed(false);
                        moveWithinScreen(windowX + Math.round(dx), windowY + Math.round(dy));
                    }
                    return true;
                case MotionEvent.ACTION_UP:
                    view.setPressed(false);
                    if (!dragging && !multiplePointers) view.performClick();
                    return true;
                case MotionEvent.ACTION_CANCEL:
                    view.setPressed(false);
                    return true;
                default:
                    return true;
            }
        }
    }
}
