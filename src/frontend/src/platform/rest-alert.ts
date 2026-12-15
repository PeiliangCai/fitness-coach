export interface RestReminder {
  workoutId: string;
  dueAt: string;
  course?: { kind: 'duration'; name: string } | { kind: 'rest' };
  voiceStartsAt?: number;
}

export interface SetCompletionReminder {
  workoutId: string;
  stamp: string;
  name: string;
}

export interface TrainingAlertPreview {
  sound: boolean;
  vibration: boolean;
  unavailable?: boolean;
}

export interface ActiveTrainingAlert {
  id: string;
  kind: 'preview' | 'set' | 'rest';
  endsAt: number;
}

export const trainingAlarmDurationMs = 8_000;

export function sameRest(a: RestReminder | null | undefined, b: RestReminder | null | undefined): boolean {
  return a === b || Boolean(a && b && a.workoutId === b.workoutId && a.dueAt === b.dueAt
    && a.voiceStartsAt === b.voiceStartsAt
    && a.course?.kind === b.course?.kind
    && (a.course?.kind !== 'duration' || b.course?.kind === 'duration' && a.course.name === b.course.name));
}

export const restAlertGraceMs = 2_000;

export function createRestClock(onDue: (rest: RestReminder) => void) {
  let rest: RestReminder | null = null;
  let alerted: RestReminder | null = null;
  let inForeground = true;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function arm(fresh = false): void {
    clearTimeout(timer);
    timer = undefined;
    const current = rest;
    if (!current || !inForeground || sameRest(current, alerted)) return;

    const due = Date.parse(current.dueAt);
    const delay = due - Date.now();
    if (!Number.isFinite(delay) || delay < (fresh ? -restAlertGraceMs : 0)) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (!inForeground || !sameRest(current, rest)) return;
      const lateBy = Date.now() - due;
      if (lateBy < 0) {
        arm();
      } else if (lateBy <= restAlertGraceMs) {
        alerted = current;
        onDue(current);
      }
    }, Math.max(0, Math.min(delay, 2_147_483_647)));
  }

  return {
    set(next: RestReminder | null, fresh = false): void {
      if (sameRest(rest, next)) return;
      rest = next;
      arm(fresh);
    },
    setForeground(active: boolean): void {
      if (inForeground === active) return;
      inForeground = active;
      arm();
    },
  };
}

let audio: AudioContext | undefined;
let stopWebPlayback: (() => void) | undefined;
let speaking: AudioBufferSourceNode | undefined;
const voiceClips = {
  1: new URL('../../android/app/src/main/res/raw/training_voice_1.wav', import.meta.url).href,
  2: new URL('../../android/app/src/main/res/raw/training_voice_2.wav', import.meta.url).href,
  3: new URL('../../android/app/src/main/res/raw/training_voice_3.wav', import.meta.url).href,
};
const decodedVoice = new Map<number, Promise<AudioBuffer>>();
const webVibration = [0, 200, 75, 200, 75, 350, 680, 200, 75, 200, 75, 350, 680,
  200, 75, 200, 75, 350, 680, 200, 75, 200, 75, 350, 680, 200, 75, 200, 75, 350];

function resumeWebRestSound(): Promise<void> | undefined {
  try {
    const Audio = window.AudioContext ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Audio) return;
    audio ??= new Audio();
    if (audio.state !== 'running') return audio.resume().catch(() => undefined);
  } catch {
    // The visible timer stays available when browser audio is blocked.
  }
}

export function prepareWebRestSound(preloadVoice = false): void {
  void resumeWebRestSound();
  if (audio && preloadVoice) {
    for (const seconds of [1, 2, 3] as const) void voiceClip(audio, seconds).catch(() => undefined);
  }
}

function voiceClip(context: AudioContext, seconds: 1 | 2 | 3): Promise<AudioBuffer> {
  const cached = decodedVoice.get(seconds);
  if (cached) return cached;
  const load = fetch(voiceClips[seconds]).then((res) => {
    if (!res.ok) throw new Error('Countdown voice clip unavailable');
    return res.arrayBuffer();
  }).then((bytes) => context.decodeAudioData(bytes)).catch((failure) => {
    decodedVoice.delete(seconds);
    throw failure;
  });
  decodedVoice.set(seconds, load);
  return load;
}

export async function playWebCountdownVoice(seconds: 1 | 2 | 3, current: () => boolean): Promise<void> {
  const context = audio;
  if (!context || context.state !== 'running') return;
  try {
    const buffer = await voiceClip(context, seconds);
    if (!current() || document.visibilityState !== 'visible' || stopWebPlayback || context.state !== 'running') return;
    stopWebCountdownVoice();
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    speaking = source;
    source.onended = () => {
      if (speaking === source) speaking = undefined;
      source.disconnect();
    };
    source.start();
  } catch { /* The visible countdown and its deadline alert still work without audio. */ }
}

export function stopWebCountdownVoice(): void {
  const source = speaking;
  if (!source) return;
  speaking = undefined;
  source.stop();
}

export function stopWebTrainingAlert(): void {
  stopWebPlayback?.();
}

export async function previewWebTrainingAlert(allowed: () => boolean): Promise<TrainingAlertPreview> {
  const resume = resumeWebRestSound();
  if (resume) {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([resume, new Promise<void>((resolve) => { timeout = setTimeout(resolve, 500); })]);
    } finally {
      clearTimeout(timeout);
    }
  }
  return allowed() ? playWebRestAlert(true, true, 'set') : { sound: false, vibration: false };
}

export function playWebRestAlert(sound = true, vibration = true, kind: 'rest' | 'set' = 'rest'): TrainingAlertPreview {
  if (document.visibilityState !== 'visible') return { sound: false, vibration: false };
  stopWebCountdownVoice();
  stopWebTrainingAlert();
  let vibrated = false;
  let tone: OscillatorNode | undefined;
  try { vibrated = vibration && navigator.vibrate?.(webVibration) === true; } catch { /* Vibration can be unavailable. */ }

  if (sound && audio?.state === 'running') try {
    const now = audio.currentTime;
    tone = audio.createOscillator();
    const gain = audio.createGain();
    tone.frequency.value = kind === 'set' ? 980 : 780;
    gain.gain.setValueAtTime(0.001, now);
    for (const [group, volume] of [.12, .17, .22, .28, .35].entries()) {
      for (const offset of [0, .28, .56]) {
        const beat = now + group * 1.58 + offset;
        gain.gain.setValueAtTime(0.001, beat);
        gain.gain.exponentialRampToValueAtTime(volume, beat + .015);
        gain.gain.exponentialRampToValueAtTime(0.001, beat + .22);
      }
    }
    tone.connect(gain).connect(audio.destination);
    tone.start(now);
    tone.stop(now + trainingAlarmDurationMs / 1000);
  } catch {
    tone?.disconnect();
    tone = undefined;
  }
  if (tone || vibrated) {
    const timer = setTimeout(() => { stopWebPlayback = undefined; }, trainingAlarmDurationMs);
    stopWebPlayback = () => {
      clearTimeout(timer);
      stopWebPlayback = undefined;
      tone?.disconnect();
      if (vibrated) navigator.vibrate?.(0);
    };
  }
  return { sound: Boolean(tone), vibration: vibrated };
}
