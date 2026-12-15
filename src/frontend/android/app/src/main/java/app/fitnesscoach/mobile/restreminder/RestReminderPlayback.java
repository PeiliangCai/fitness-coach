package app.fitnesscoach.mobile.restreminder;

import android.content.Context;
import android.media.AudioAttributes;
import android.media.AudioFocusRequest;
import android.media.AudioManager;
import android.media.MediaPlayer;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.VibrationAttributes;
import android.os.VibrationEffect;
import android.os.Vibrator;
import android.util.Log;
import app.fitnesscoach.mobile.R;

final class RestReminderPlayback {
    static final long DURATION_MS = 8_000;
    static final int STREAM = AudioManager.STREAM_ALARM;
    private static final int FOCUS = AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK;
    private static final String TAG = "RestReminder";
    private static final AudioAttributes CHIME = attributes(STREAM == AudioManager.STREAM_ALARM
        ? AudioAttributes.USAGE_ALARM : AudioAttributes.USAGE_MEDIA);
    private static final AudioAttributes HAPTICS = attributes(AudioAttributes.USAGE_ALARM);
    private static final long[] VIBRATION = {0,
        200, 75, 200, 75, 350, 680,
        200, 75, 200, 75, 350, 680,
        200, 75, 200, 75, 350, 680,
        200, 75, 200, 75, 350, 680,
        200, 75, 200, 75, 350};

    record Output(boolean sound, boolean vibration) {}

    private final Context context;
    private final AudioManager audio;
    private final Vibrator vibrator;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private MediaPlayer player;
    private Object speaking;
    private Runnable abandonFocus;
    private Runnable timeout;
    private boolean vibrating;

    RestReminderPlayback(Context context, AudioManager audio, Vibrator vibrator) {
        this.context = context;
        this.audio = audio;
        this.vibrator = vibrator;
    }

    private static AudioAttributes attributes(int usage) {
        return new AudioAttributes.Builder().setUsage(usage)
            .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION).build();
    }

    Output start(boolean sound, boolean vibration, Runnable finished) {
        stop();
        boolean vibrationRequested = vibration && vibrate();
        boolean soundStarted = sound && startSound(R.raw.training_timer_alarm);
        if (soundStarted || vibrationRequested) {
            timeout = () -> {
                stop();
                finished.run();
            };
            handler.postDelayed(timeout, DURATION_MS);
        }
        return new Output(soundStarted, vibrationRequested);
    }

    boolean speak(int recording, Object voice) {
        if (timeout != null) return false;
        stopSound();
        speaking = voice;
        return startSound(recording);
    }

    void stopVoice(Object voice) {
        if (speaking != null && (voice == null || speaking == voice)) stopSound();
    }

    void stop() {
        if (timeout != null) handler.removeCallbacks(timeout);
        timeout = null;
        stopSound();
        if (vibrating) {
            vibrating = false;
            try {
                vibrator.cancel();
            } catch (RuntimeException unavailable) {
                Log.w(TAG, "Unable to cancel the workout timer vibration", unavailable);
            }
        }
    }

    @SuppressWarnings("deprecation")
    private boolean requestAudioFocus() {
        AudioManager.OnAudioFocusChangeListener listener = new AudioManager.OnAudioFocusChangeListener() {
            @Override
            public void onAudioFocusChange(int change) {
                if (focusListener == this && (change == AudioManager.AUDIOFOCUS_LOSS
                    || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)) stopSound();
            }
        };
        if (Build.VERSION.SDK_INT >= 26) {
            AudioFocusRequest request = new AudioFocusRequest.Builder(FOCUS).setAudioAttributes(CHIME)
                .setOnAudioFocusChangeListener(listener, handler).build();
            if (audio.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
                focusListener = listener;
                abandonFocus = () -> audio.abandonAudioFocusRequest(request);
                return true;
            }
        } else if (audio.requestAudioFocus(listener, STREAM, FOCUS) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED) {
            focusListener = listener;
            abandonFocus = () -> audio.abandonAudioFocus(listener);
            return true;
        }
        Log.d(TAG, "Audio focus unavailable for the workout timer chime");
        return false;
    }

    private AudioManager.OnAudioFocusChangeListener focusListener;

    private boolean startSound(int recording) {
        try {
            if (!requestAudioFocus()) {
                stopSound();
                return false;
            }
            player = MediaPlayer.create(context, recording, CHIME, 0);
            if (player == null) {
                stopSound();
                return false;
            }
            player.setOnCompletionListener(finished -> {
                if (player == finished) stopSound();
            });
            player.setOnErrorListener((failed, what, extra) -> {
                if (player == failed) stopSound();
                Log.w(TAG, "Workout timer sound failed during playback: " + what + "/" + extra);
                return true;
            });
            player.start();
            return true;
        } catch (RuntimeException unavailable) {
            stopSound();
            Log.w(TAG, "Unable to play the workout timer chime", unavailable);
            return false;
        }
    }

    private void stopSound() {
        MediaPlayer playing = player;
        Runnable releaseFocus = abandonFocus;
        player = null;
        speaking = null;
        abandonFocus = null;
        focusListener = null;
        try {
            if (playing != null) playing.release();
        } finally {
            if (releaseFocus != null) releaseFocus.run();
        }
    }

    @SuppressWarnings("deprecation")
    private boolean vibrate() {
        try {
            if (Build.VERSION.SDK_INT >= 33) {
                vibrator.vibrate(VibrationEffect.createWaveform(VIBRATION, -1), VibrationAttributes.createForUsage(VibrationAttributes.USAGE_ALARM));
            } else if (Build.VERSION.SDK_INT >= 26) {
                vibrator.vibrate(VibrationEffect.createWaveform(VIBRATION, -1), HAPTICS);
            } else {
                vibrator.vibrate(VIBRATION, -1, HAPTICS);
            }
            vibrating = true;
            return true;
        } catch (RuntimeException unavailable) {
            Log.w(TAG, "Unable to vibrate for the workout timer", unavailable);
            return false;
        }
    }
}
