import { Capacitor } from '@capacitor/core';
import type { PermissionState } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import type { LocalNotificationSchema } from '@capacitor/local-notifications';
import { reactive, shallowReadonly } from 'vue';
import { mirrorTrainingPreferences, type TrainingPreference, type TrainingPreferences } from '../features/training/trainingPreferences';
import { atLocalTime, dailyWindow, datesIn, localDay, schedulingMarginMs, windowElapsedToday } from '../platform/notification-calendar';
import type { DailyReminder, DailyWindow } from '../platform/notification-calendar';
import { androidAlertPreview, androidCountdownVoice, androidRestReminder, androidSetReminders, androidStoppableAlert, type AndroidRestReminderStatus } from '../platform/android-rest-reminder';
import { createRestClock, playWebRestAlert, prepareWebRestSound, previewWebTrainingAlert, restAlertGraceMs, sameRest,
  stopWebCountdownVoice, stopWebTrainingAlert, trainingAlarmDurationMs } from '../platform/rest-alert';
import type { ActiveTrainingAlert, RestReminder, SetCompletionReminder, TrainingAlertPreview } from '../platform/rest-alert';
import { appName } from './brand';

type NotificationPermission = PermissionState | 'unknown' | 'unsupported';

interface NotificationAction {
  kind: 'rest' | 'set' | 'daily';
  key: string;
  stamp?: string;
  trainingAlert?: boolean;
}

interface NoticeData extends NotificationAction {
  app: 'fitness-coach';
  owner: string;
  stamp: string;
  day?: string;
  exact?: boolean;
  sound?: 'system' | 'training-alarm';
  course?: RestReminder['course'];
}

interface DailyHistory {
  handledDay?: string;
  window?: DailyWindow;
}

const native = Capacitor.isNativePlatform();
const systemSupported = native && Capacitor.isPluginAvailable('LocalNotifications');
const android = systemSupported && Capacitor.getPlatform() === 'android';
const restPromptKey = 'fitness-coach.rest-permission-requested';
const deviceDefaultKey = (kind: 'rest' | 'exact') => `fitness-coach.notification-device-default.${kind}`;
interface ReminderAccount {
  owner: string;
  preferences: TrainingPreferences;
  save: (kind: Exclude<TrainingPreference, 'overlay'>, enabled: boolean, fromIntro: boolean) => Promise<void>;
}
const restSchedulingMarginMs = 250;
const iosTrainingSound = 'training_timer_alarm.wav';
const state = reactive<{
  permission: NotificationPermission;
  exactPermission: NotificationPermission;
  requestingPermission: boolean;
  requestingExactPermission: boolean;
  restEnabled: boolean;
  foreground: boolean;
  restStatus: AndroidRestReminderStatus | null;
  activeAlert: ActiveTrainingAlert | null;
  restError: string | null;
  restChoicePending: boolean;
  exactEnabled: boolean;
  exactChoicePending: boolean;
  dailyEnabled: boolean;
  restTarget: RestReminder | null;
  action: NotificationAction | null;
  error: string | null;
}>({
  permission: systemSupported ? 'unknown' : 'unsupported', exactPermission: android ? 'unknown' : 'unsupported',
  requestingPermission: false, requestingExactPermission: false,
  restEnabled: Boolean(androidRestReminder) || !systemSupported, foreground: true, restStatus: null, activeAlert: null, restError: null,
  restChoicePending: false, exactEnabled: false, exactChoicePending: false,
  dailyEnabled: false, restTarget: null, action: null, error: null,
});

let account: string | null = null;
let reminderAccount: ReminderAccount | null = null;
let desiredRest: RestReminder | null | undefined;
let desiredDaily: DailyReminder | null | undefined;
let handledRest: string | undefined;
let handledSet: string | undefined;
let armedRestId: number | undefined;
let signaledCourse: string | undefined;
let recentCourse: { owner: string; stamp: string; until: number } | undefined;
let recentCourseCleanup: ReturnType<typeof setTimeout> | undefined;
let inForeground = true;
let restChoice: boolean | undefined;
let exactChoice: boolean | undefined;
let restDeviceDefault: boolean | undefined;
let exactDeviceDefault: boolean | undefined;
let permissionRequest: Promise<NotificationPermission> | undefined;
let exactPermissionRequest: Promise<NotificationPermission> | undefined;
let start: Promise<unknown> | undefined;
let tasks = Promise.resolve();
let restSync = Promise.resolve();
let restSyncRevision = 0;
const restClock = createRestClock(onRestDeadline);
let activeAlertTimeout: ReturnType<typeof setTimeout> | undefined;
let alertRevision = 0;
let webAlertId = 0;
let webAlertWorkout: string | undefined;

function setActiveAlert(alert: ActiveTrainingAlert | null): void {
  alertRevision += 1;
  clearTimeout(activeAlertTimeout);
  const remaining = alert ? alert.endsAt - Date.now() : 0;
  state.activeAlert = remaining > 0 ? alert : null;
  if (remaining > 0) activeAlertTimeout = setTimeout(() => setActiveAlert(null), remaining);
}

function recordWebAlert(result: TrainingAlertPreview, kind: ActiveTrainingAlert['kind'], workoutId?: string): void {
  webAlertWorkout = workoutId;
  setActiveAlert(result.sound || result.vibration
    ? { id: `web-${++webAlertId}`, kind, endsAt: Date.now() + trainingAlarmDurationMs } : null);
}

function stopWebAlert(): void {
  stopWebTrainingAlert();
  webAlertWorkout = undefined;
  setActiveAlert(null);
}

function notice(value: unknown): NoticeData | undefined {
  if (!value || typeof value !== 'object') return;
  const item = value as Partial<NoticeData>;
  if (item.app === 'fitness-coach' && (item.kind === 'rest' || item.kind === 'set' || item.kind === 'daily') &&
    typeof item.owner === 'string' && typeof item.key === 'string' && typeof item.stamp === 'string') return item as NoticeData;
}

function enqueue(task: () => Promise<void>): Promise<void> {
  if (!systemSupported) return Promise.resolve();
  tasks = tasks.then(task).catch(() => { state.error = '无法安排系统提醒，请检查通知设置。'; });
  return tasks;
}

function historyKey(userId: string): string {
  return `fitness-coach.daily.${userId}`;
}

function readHistory(userId: string): DailyHistory {
  try {
    return (JSON.parse(localStorage.getItem(historyKey(userId)) ?? '{}') as DailyHistory | null) ?? {};
  } catch {
    return {};
  }
}

function saveHistory(userId: string, history: DailyHistory): void {
  writeSetting(historyKey(userId), JSON.stringify(history));
}

function readSetting(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

function writeSetting(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* The setting stays active in this app session. */ }
}

function rememberDeviceDefault(kind: 'rest' | 'exact', enabled: boolean): boolean {
  const key = deviceDefaultKey(kind);
  const saved = readSetting(key);
  if (saved === 'on' || saved === 'off') return saved === 'on';
  writeSetting(key, enabled ? 'on' : 'off');
  return enabled;
}

function publishChoices() {
  const restEnabled = restChoice ?? (androidRestReminder ? true : restDeviceDefault ?? !systemSupported);
  if (state.restEnabled !== restEnabled) {
    state.restEnabled = restEnabled;
    restClock.set(restEnabled && !usesAndroidRest(desiredRest) ? desiredRest ?? null : null);
  }
  state.exactEnabled = exactChoice ?? exactDeviceDefault ?? false;
  const canPromptRest = androidRestReminder
    ? state.permission === 'prompt' || state.permission === 'prompt-with-rationale'
    : restDeviceDefault === false;
  state.restChoicePending = Boolean(account && restChoice === undefined && canPromptRest);
  state.exactChoicePending = Boolean(account && exactChoice === undefined && exactDeviceDefault === false);
}

function readRestTarget(owner: string): RestReminder | null {
  try {
    const storage = native ? localStorage : sessionStorage;
    const target = JSON.parse(storage.getItem(`fitness-coach.rest-target.${owner}`) ?? 'null') as Partial<RestReminder> | null;
    if (typeof target?.workoutId === 'string' && typeof target.dueAt === 'string' && Number.isFinite(Date.parse(target.dueAt))) {
      const course = target.course;
      return {
        workoutId: target.workoutId, dueAt: target.dueAt,
        ...(course?.kind === 'rest' || (course?.kind === 'duration' && typeof course.name === 'string') ? { course } : {}),
        ...(Number.isFinite(target.voiceStartsAt) ? { voiceStartsAt: target.voiceStartsAt } : {}),
      };
    }
  } catch { /* An unavailable or invalid saved timer cannot trigger an alert. */ }
  return null;
}

function saveRestTarget(owner: string, target: RestReminder | null): void {
  try {
    const storage = native ? localStorage : sessionStorage;
    const key = `fitness-coach.rest-target.${owner}`;
    if (target) storage.setItem(key, JSON.stringify(target));
    else storage.removeItem(key);
  } catch { /* The live timer is still available. */ }
}

function restData(owner: string, rest: RestReminder, exact: boolean): NoticeData {
  return {
    app: 'fitness-coach', owner, kind: 'rest', key: rest.workoutId, stamp: `${rest.workoutId}|${rest.dueAt}`, exact,
    sound: android ? undefined : 'training-alarm',
    ...(rest.course ? { course: rest.course } : {}),
  };
}

function usesAndroidRest(rest: RestReminder | null | undefined): boolean {
  return Boolean(androidRestReminder && (androidSetReminders || rest?.course?.kind !== 'duration'));
}

function syncAndroidRest(fresh = false, clear = false, suppressPrevious = false): Promise<void> {
  if (!androidRestReminder || !clear && state.restEnabled && desiredRest === undefined) return restSync;
  const revision = ++restSyncRevision;
  const rest = !clear && state.restEnabled && usesAndroidRest(desiredRest) ? desiredRest : null;
  const target = account && rest ? {
    owner: account, workoutId: rest.workoutId, stamp: `${rest.workoutId}|${rest.dueAt}`,
    dueAt: Date.parse(rest.dueAt), exact: state.exactEnabled,
    ...(rest.course?.kind === 'duration' ? { action: rest.course.name } : {}),
    ...(androidCountdownVoice ? { voiceStartsAt: rest.voiceStartsAt ?? Date.parse(rest.dueAt) - 3_000 } : {}),
  } : null;
  // Call the native bridge without waiting for daily notification reconciliation.
  const settleElapsed = androidSetReminders && !clear && state.restEnabled && !suppressPrevious;
  const clearAlert = androidStoppableAlert && (clear || !state.restEnabled);
  restSync = androidRestReminder.sync({ target, fresh, ...(settleElapsed ? { settleElapsed } : {}),
    ...(clearAlert ? { clearAlert } : {}) }).then(() => {
    if (restSyncRevision === revision) state.restError = null;
  }).catch(() => {
    if (restSyncRevision === revision) state.restError = '无法安排训练计时提醒。';
  });
  return restSync;
}

function notificationId(data: NoticeData): number {
  const key = [data.owner, data.kind, data.key, data.stamp, data.day].join('|');
  let hash = 17;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash, 31) + key.charCodeAt(i) | 0;
  return (hash & 0x3fff_ffff) + 1;
}

function buildNotice(extra: NoticeData, schedule: LocalNotificationSchema['schedule'], exact: boolean): LocalNotificationSchema {
  const rest = extra.kind === 'rest';
  const timedAction = rest && extra.course?.kind === 'duration' ? extra.course.name : undefined;
  return {
    id: notificationId(extra), extra, schedule, isExactNotification: exact, foreground: true,
    isExactMandatory: rest && android && exact,
    title: timedAction ? '动作计时结束' : rest ? '休息结束' : '训练待办',
    body: timedAction ? `「${timedAction}」已到时，打开应用继续跟练。`
      : extra.course?.kind === 'rest' ? '打开应用继续跟练。'
        : rest ? '可以开始下一组了。' : '打开应用开始、继续训练或请假。',
    sound: rest && !android ? iosTrainingSound : undefined,
    autoCancel: rest || undefined,
    channelId: android ? (rest ? 'training-rest' : 'daily-training') : undefined,
  };
}

async function prepare(): Promise<void> {
  start ??= (async () => {
    if (android) {
      await Promise.allSettled([
        ...(!androidRestReminder ? [LocalNotifications.createChannel({
          id: 'training-rest', name: `${appName} · 组间休息`, importance: 4, vibration: true, visibility: 0,
        })] : []),
        LocalNotifications.createChannel({ id: 'daily-training', name: `${appName} · 训练待办`, importance: 3, vibration: true, visibility: 0 }),
      ]);
    }
    if (androidStoppableAlert) {
      await androidRestReminder?.addListener('alertChanged', ({ alert }) => setActiveAlert(alert));
    }
    await LocalNotifications.addListener('localNotificationActionPerformed', ({ actionId, notification }) => {
      const extra = notice(notification.extra);
      if (actionId !== 'tap' || !extra || extra.owner !== account) return;
      state.action = { key: extra.key, kind: extra.kind, stamp: extra.stamp, trainingAlert: extra.trainingAlert };
      if (extra.kind === 'rest') handledRest = extra.stamp;
      void enqueue(async () => {
        if (extra.kind === 'daily') {
          const history = readHistory(extra.owner);
          history.handledDay = extra.day ?? localDay(new Date());
          saveHistory(extra.owner, history);
        } else {
          await LocalNotifications.cancel({ notifications: [{ id: notification.id }] });
        }
        await LocalNotifications.removeDeliveredNotificationsById({ ids: [notification.id] });
      });
    });
  })().catch((error) => {
    start = undefined;
    throw error;
  });
  await start;
}

async function currentPermission(): Promise<void> {
  const wasExactEnabled = state.exactEnabled;
  const display = await LocalNotifications.checkPermissions();
  const enabled = android && display.display === 'granted' ? await LocalNotifications.areEnabled() : undefined;
  state.permission = enabled?.value === false ? 'denied' : display.display;
  // Snapshot the original device behavior once. A later grant must not opt other accounts in.
  if (!androidRestReminder) {
    restDeviceDefault ??= rememberDeviceDefault('rest', state.permission === 'granted' || readSetting(restPromptKey) === '1');
  }
  if (android) {
    const exact = await LocalNotifications.checkExactNotificationSetting().catch(() => undefined);
    state.exactPermission = exact?.exact_alarm ?? 'unknown';
    if (exact) exactDeviceDefault ??= rememberDeviceDefault('exact', exact.exact_alarm === 'granted');
  }
  if (androidRestReminder) state.restStatus = await androidRestReminder.getStatus().catch(() => null);
  if (androidStoppableAlert) {
    const revision = alertRevision;
    const snapshot = await androidRestReminder?.getAlert().catch(() => undefined);
    if (snapshot && revision === alertRevision) setActiveAlert(snapshot.alert);
  }
  publishChoices();
  if (wasExactEnabled !== state.exactEnabled) void syncAndroidRest();
}

function onRestDeadline(rest: RestReminder): void {
  if (!state.restEnabled || !inForeground || !sameRest(rest, desiredRest)) return;
  if (rest.course) {
    if (!account || usesAndroidRest(rest) || document.visibilityState !== 'visible') return;
    const extra = restData(account, rest, false);
    const lateBy = Date.now() - Date.parse(rest.dueAt);
    if (lateBy < 0 || lateBy > restAlertGraceMs || signaledCourse === extra.stamp || handledRest === extra.stamp) return;
    signaledCourse = extra.stamp;
    if (armedRestId === notificationId(extra)) return;
    const info = state.restStatus;
    if (android && info && (!info.channelEnabled || info.deviceMode === 'silent' || info.deviceMode === 'dnd')) return;
    const kind = rest.course.kind === 'duration' ? 'set' : 'rest';
    recordWebAlert(playWebRestAlert(!info || (info.deviceMode === 'normal' && info.soundEnabled), info?.vibrationEnabled ?? true,
      kind), kind, rest.workoutId);
    return;
  }
  if (!systemSupported) {
    recordWebAlert(playWebRestAlert(), 'rest', rest.workoutId);
    return;
  }

  void enqueue(async () => {
    if (!account || !inForeground || !state.restEnabled || state.permission !== 'granted' || !sameRest(rest, desiredRest) ||
      Date.now() - Date.parse(rest.dueAt) > restAlertGraceMs) return;
    const extra = restData(account, rest, false);
    if (armedRestId === notificationId(extra) || handledRest === extra.stamp) return;
    const schedule = android ? { at: new Date(rest.dueAt) } : undefined;
    await LocalNotifications.schedule({ notifications: [buildNotice(extra, schedule, false)] });
    if (account === extra.owner && sameRest(rest, desiredRest)) handledRest = extra.stamp;
  });
}

async function signalSetCompletion(owner: string, set: SetCompletionReminder): Promise<void> {
  if (owner !== account || !state.restEnabled || handledSet === set.stamp) return;
  handledSet = set.stamp;
  if (androidSetReminders && androidRestReminder) {
    try {
      await androidRestReminder.completeSet({ ...set, owner });
    } catch {
      if (owner === account) state.restError = '无法发出本组完成提醒。';
    }
    return;
  }
  if (!android && systemSupported && state.permission === 'granted') {
    await enqueue(async () => {
      if (owner !== account || !state.restEnabled) return;
      await prepare();
      const extra: NoticeData = { app: 'fitness-coach', owner, kind: 'set', key: set.workoutId, stamp: set.stamp };
      await LocalNotifications.schedule({ notifications: [{
        id: notificationId(extra), extra, title: '本组完成', body: `「${set.name}」已完成。`, sound: iosTrainingSound, foreground: true, autoCancel: true,
      }] });
    });
    return;
  }
  if (!inForeground) return;
  const info = state.restStatus;
  if (info && (!info.channelEnabled || info.deviceMode === 'silent' || info.deviceMode === 'dnd')) return;
  recordWebAlert(playWebRestAlert(!info || (info.deviceMode === 'normal' && info.soundEnabled), info?.vibrationEnabled ?? true, 'set'), 'set', set.workoutId);
}

async function cancelRest(owner: string, rest: RestReminder): Promise<void> {
  const id = notificationId(restData(owner, rest, false));
  await LocalNotifications.cancel({ notifications: [{ id }] });
  await LocalNotifications.removeDeliveredNotificationsById({ ids: [id] });
  if (armedRestId === id) armedRestId = undefined;
}

function setRest(rest: RestReminder | null, fresh = false, suppressPrevious = false): Promise<void> {
  if (sameRest(rest, desiredRest)) return androidRestReminder ? restSync : tasks;
  const previous = desiredRest;
  const owner = account;
  let preserve = false;
  if (owner && previous?.course && !usesAndroidRest(previous) && !suppressPrevious) {
    onRestDeadline(previous);
    const extra = restData(owner, previous, false);
    const now = Date.now();
    const due = Date.parse(previous.dueAt);
    preserve = armedRestId === notificationId(extra) && now >= due && now - due <= restAlertGraceMs;
    if (preserve) {
      recentCourse = { owner, stamp: extra.stamp, until: due + restAlertGraceMs };
      clearTimeout(recentCourseCleanup);
      recentCourseCleanup = setTimeout(() => {
        recentCourse = undefined;
        void enqueue(reconcile);
      }, recentCourse.until - now);
    }
  }
  desiredRest = rest;
  restClock.set(state.restEnabled && !usesAndroidRest(rest) ? rest : null, fresh);
  const nativeUpdate = syncAndroidRest(fresh, false, suppressPrevious);
  if (owner && previous && !usesAndroidRest(previous) && !preserve) void enqueue(() => cancelRest(owner, previous));
  if (androidRestReminder && usesAndroidRest(rest) && usesAndroidRest(previous)) return nativeUpdate;
  return Promise.all([nativeUpdate, enqueue(reconcile)]).then(() => undefined);
}

async function reconcile(): Promise<void> {
  await prepare();
  await currentPermission();
  const owner = account;
  const rest = desiredRest;
  const daily = desiredDaily;
  const [{ notifications: pending }, { notifications: delivered }] = await Promise.all([
    LocalNotifications.getAll({ state: 'SCHEDULED' }), LocalNotifications.getAll({ state: 'TRIGGERED' }),
  ]);
  const now = new Date();
  const ownerAllowed = owner && state.permission === 'granted' ? owner : null;
  const exact = state.exactEnabled && state.exactPermission === 'granted';
  const next: LocalNotificationSchema[] = [];
  let dailyStamp: string | undefined;
  let nextWindow: DailyWindow | undefined;
  let history: DailyHistory | undefined;
  const restEnabled = state.restEnabled;
  const activeRest = ownerAllowed && restEnabled && rest && !usesAndroidRest(rest) ? restData(ownerAllowed, rest, exact) : undefined;
  const restAt = rest ? Date.parse(rest.dueAt) : 0;
  const canScheduleRest = (!android || exact || rest?.course?.kind === 'duration') && activeRest && activeRest.stamp !== handledRest;
  const matchesRest = (extra: NoticeData) => canScheduleRest && extra.stamp === activeRest.stamp &&
    (android ? extra.exact === exact : extra.sound === activeRest.sound);
  if (canScheduleRest && restAt > now.getTime() + restSchedulingMarginMs) {
    next.push(buildNotice(activeRest, { at: new Date(restAt), allowWhileIdle: true }, exact));
  }

  if (owner && daily !== undefined) {
    history = readHistory(owner);
    if (windowElapsedToday(history.window, now)) history.handledDay = localDay(now);
  }
  if (ownerAllowed && daily && history) {
    nextWindow = dailyWindow(daily, now, history.handledDay);
    if (nextWindow) {
      const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      dailyStamp = [daily.workoutKey, daily.scheduledDate, daily.time, zone, exact].join('|');
      const extra: NoticeData = { app: 'fitness-coach', owner: ownerAllowed, kind: 'daily', key: daily.workoutKey, stamp: dailyStamp };
      if (!nextWindow.last) {
        const [hour, minute] = daily.time.split(':').map(Number);
        next.push(buildNotice(extra, { on: { hour, minute, second: 0 }, allowWhileIdle: true }, exact));
      } else {
        for (const day of datesIn(nextWindow)) {
          next.push(buildNotice({ ...extra, day }, { at: atLocalTime(day, daily.time), allowWhileIdle: true }, exact));
        }
      }
    }
  }

  const upToDate = () => owner === account && rest === desiredRest && daily === desiredDaily && restEnabled === state.restEnabled
    && exact === (state.exactEnabled && state.exactPermission === 'granted');
  if (!upToDate()) return;
  const nextIds = new Set(next.map(({ id }) => id));
  const preserveCourse = (extra: NoticeData) => extra.kind === 'rest' && recentCourse?.owner === extra.owner
    && recentCourse.stamp === extra.stamp && now.getTime() <= recentCourse.until;
  let restoreRestId: number | undefined;
  const removePending = pending.filter((item) => {
    const extra = notice(item.extra);
    if (!extra) return false;
    if (extra.owner !== ownerAllowed) return true;
    if (preserveCourse(extra)) return false;
    if (extra.kind === 'set') return false;
    if ((extra.kind === 'rest' && rest === undefined && !androidRestReminder) || (extra.kind === 'daily' && daily === undefined)) return false;
    if (extra.kind === 'rest') {
      const keep = matchesRest(extra) && restAt + restAlertGraceMs >= now.getTime();
      if (keep) {
        if (android && armedRestId !== item.id && nextIds.has(item.id)) restoreRestId = item.id;
        else armedRestId = item.id;
      }
      return !keep;
    }
    return !nextIds.has(item.id);
  });
  const removeDelivered = delivered.filter((item) => {
    const extra = notice(item.extra);
    if (!extra) return false;
    if (extra.owner !== ownerAllowed) return true;
    if (preserveCourse(extra)) return false;
    if (extra.kind === 'set') return false;
    if (extra.kind === 'rest') {
      if (matchesRest(extra)) armedRestId = item.id;
      return usesAndroidRest(rest) || rest !== undefined && extra.stamp !== activeRest?.stamp;
    }
    return daily !== undefined && extra.stamp !== dailyStamp;
  });
  const cancelIds = new Set(removePending.map(({ id }) => id));
  for (const item of delivered) {
    // Android classifies past-due requests as triggered even if an idle alarm is still waiting.
    const extra = notice(item.extra);
    if (android && extra?.kind === 'rest' && !preserveCourse(extra) &&
      (removeDelivered.includes(item) || restAt + restAlertGraceMs < now.getTime())) cancelIds.add(item.id);
  }
  if (cancelIds.size) {
    await LocalNotifications.cancel({ notifications: [...cancelIds].map((id) => ({ id })) });
    if (armedRestId && cancelIds.has(armedRestId) && restAt > now.getTime()) armedRestId = undefined;
  }
  if (removeDelivered.length) {
    await LocalNotifications.removeDeliveredNotificationsById({ ids: removeDelivered.map(({ id }) => id) });
  }
  if (!upToDate()) return;

  const pendingIds = new Set(pending.map(({ id }) => id));
  for (const { id } of removePending) pendingIds.delete(id);
  if (restoreRestId !== undefined) pendingIds.delete(restoreRestId);
  const add = next.filter(({ id, schedule, extra }) => {
    const margin = notice(extra)?.kind === 'rest' ? restSchedulingMarginMs : schedulingMarginMs;
    return !pendingIds.has(id) && (!schedule?.at || schedule.at.getTime() > Date.now() + margin);
  });
  const addedRest = add.find(({ extra }) => notice(extra)?.kind === 'rest');
  if (addedRest) {
    await LocalNotifications.schedule({ notifications: [addedRest] });
    armedRestId = addedRest.id;
  }
  const addDaily = add.filter((item) => item !== addedRest);
  if (addDaily.length && upToDate()) await LocalNotifications.schedule({ notifications: addDaily });

  if (history && owner) saveHistory(owner, { handledDay: history.handledDay, window: nextWindow });
  state.error = null;
}

export const notifications = {
  native,
  android,
  androidRest: Boolean(androidRestReminder),
  androidStoppableAlert,
  systemSupported,
  state: shallowReadonly(state),
  bindAccount(binding: ReminderAccount | null): Promise<void> {
    const userId = binding?.owner ?? null;
    reminderAccount = binding;
    let restUpdate = restSync;
    if (userId !== account) {
      if (androidStoppableAlert) setActiveAlert(null);
      else stopWebAlert();
      const previousAccount = account;
      if (account) saveRestTarget(account, null);
      account = userId;
      state.restTarget = userId ? readRestTarget(userId) : null;
      desiredRest = state.restTarget ? undefined : null;
      desiredDaily = userId ? undefined : null;
      handledRest = undefined;
      handledSet = undefined;
      armedRestId = undefined;
      signaledCourse = undefined;
      recentCourse = undefined;
      clearTimeout(recentCourseCleanup);
      restClock.set(null);
      restChoice = binding?.preferences.rest;
      exactChoice = binding?.preferences.exact;
      publishChoices();
      const dailySetting = binding?.preferences.daily;
      state.dailyEnabled = dailySetting ?? Boolean(userId && readHistory(userId).window);
      if (state.dailyEnabled && userId && dailySetting === undefined) mirrorTrainingPreferences(userId, { daily: true });
      state.action = null;
      restUpdate = syncAndroidRest(false, Boolean(previousAccount));
    }
    return Promise.all([restUpdate, enqueue(reconcile)]).then(() => undefined);
  },
  refresh(): Promise<void> {
    return enqueue(reconcile);
  },
  requestPermission(): Promise<NotificationPermission> {
    if (permissionRequest) return permissionRequest;
    if (!systemSupported || state.permission === 'granted' || state.permission === 'denied') {
      return Promise.resolve(state.permission);
    }
    if (!androidRestReminder) restDeviceDefault ??= rememberDeviceDefault('rest', readSetting(restPromptKey) === '1');
    state.requestingPermission = true;
    permissionRequest = (async () => {
      const result = await LocalNotifications.requestPermissions();
      state.permission = result.display;
      await enqueue(reconcile);
      return state.permission;
    })().finally(() => {
      state.requestingPermission = false;
      permissionRequest = undefined;
    });
    return permissionRequest;
  },
  requestExactPermission(): Promise<NotificationPermission> {
    if (exactPermissionRequest) return exactPermissionRequest;
    if (!android || state.permission !== 'granted' || state.exactPermission === 'granted') {
      return Promise.resolve(state.exactPermission);
    }
    exactDeviceDefault ??= rememberDeviceDefault('exact', false);
    state.requestingExactPermission = true;
    exactPermissionRequest = (async () => {
      const result = await LocalNotifications.changeExactNotificationSetting();
      state.exactPermission = result.exact_alarm;
      await enqueue(reconcile);
      return state.exactPermission;
    })().finally(() => {
      state.requestingExactPermission = false;
      exactPermissionRequest = undefined;
    });
    return exactPermissionRequest;
  },
  prepareForTraining(): void {
    if (!androidCountdownVoice && state.restEnabled) prepareWebRestSound(true);
  },
  async previewTrainingAlert(): Promise<TrainingAlertPreview> {
    if (!state.restEnabled || !inForeground || document.visibilityState !== 'visible') return { sound: false, vibration: false };
    if (androidRestReminder) {
      if (androidAlertPreview) {
        const { status, alert, ...result } = await androidRestReminder.preview();
        if (status) state.restStatus = status;
        if (alert !== undefined) setActiveAlert(alert);
        return result;
      }
      return { sound: false, vibration: false, unavailable: true };
    }
    const result = await previewWebTrainingAlert(() => state.restEnabled && inForeground);
    if (state.restEnabled && inForeground) recordWebAlert(result, 'preview');
    return result;
  },
  async stopTrainingAlert(id: string): Promise<void> {
    if (androidStoppableAlert && androidRestReminder) {
      const { stopped } = await androidRestReminder.stopAlert({ id });
      if (stopped && state.activeAlert?.id === id) setActiveAlert(null);
    } else if (state.activeAlert?.id === id) {
      stopWebAlert();
    }
  },
  acknowledgeTrainingAlert(workoutId: string): void {
    if (androidStoppableAlert && androidRestReminder && account) {
      void androidRestReminder.acknowledgeWorkout({ owner: account, workoutId }).catch(() => undefined);
    } else if (state.activeAlert && (state.activeAlert.kind === 'preview' || webAlertWorkout === workoutId)) {
      stopWebAlert();
    }
  },
  signalSetCompletion,
  async openAndroidNotificationSettings(channel = false): Promise<void> {
    await androidRestReminder?.openSettings({ channel });
  },
  setForeground(active: boolean): void {
    inForeground = active;
    state.foreground = active;
    restClock.setForeground(active);
    if (!active) stopWebCountdownVoice();
    if (!active && !androidStoppableAlert) stopWebAlert();
  },
  cancelRestEarly(owner: string, expected: RestReminder | null): boolean {
    if (owner !== account || !expected || !sameRest(expected, state.restTarget)) return false;
    state.restTarget = null;
    saveRestTarget(owner, null);
    void setRest(null, false, true);
    notifications.acknowledgeTrainingAlert(expected.workoutId);
    return true;
  },
  trackRest(owner: string, rest: RestReminder | null): Promise<void> {
    if (owner !== account) return tasks;
    state.restTarget = rest;
    saveRestTarget(owner, rest);
    return setRest(rest, true);
  },
  confirmRest(owner: string, rest: RestReminder | null): Promise<void> {
    if (owner !== account) return tasks;
    if (!rest && state.restTarget) {
      state.restTarget = null;
      saveRestTarget(owner, null);
    }
    return setRest(rest);
  },
  async setRestEnabled(enabled: boolean, fromIntro = false): Promise<void> {
    const binding = reminderAccount;
    if (!binding) return;
    if (enabled && !androidCountdownVoice) prepareWebRestSound(true);
    await binding.save('rest', enabled, fromIntro);
    if (binding !== reminderAccount) return;
    const rest = desiredRest;
    restChoice = enabled;
    publishChoices();
    if (!enabled && !androidStoppableAlert) stopWebAlert();
    if (androidRestReminder) await syncAndroidRest();
    if (!enabled && rest && !usesAndroidRest(rest)) void enqueue(() => cancelRest(binding.owner, rest));
    if (enabled && systemSupported && state.permission !== 'granted' && state.permission !== 'denied') {
      await notifications.requestPermission();
      return;
    }
    return enqueue(reconcile);
  },
  async setExactEnabled(enabled: boolean, fromIntro = false): Promise<void> {
    const binding = reminderAccount;
    if (!binding || !android) return;
    await binding.save('exact', enabled, fromIntro);
    if (binding !== reminderAccount) return;
    exactChoice = enabled;
    publishChoices();
    if (androidRestReminder) await syncAndroidRest();
    if (enabled && state.permission === 'granted' && state.exactPermission !== 'granted') {
      await notifications.requestExactPermission();
      return;
    }
    return enqueue(reconcile);
  },
  async setDailyEnabled(enabled: boolean): Promise<void> {
    const binding = reminderAccount;
    if (!binding) return;
    await binding.save('daily', enabled, false);
    if (binding !== reminderAccount) return;
    state.dailyEnabled = enabled;
    if (enabled && systemSupported) await notifications.requestPermission();
  },
  setDaily(daily: DailyReminder | null): Promise<void> {
    if (daily === desiredDaily || daily && desiredDaily?.workoutKey === daily.workoutKey &&
      desiredDaily.scheduledDate === daily.scheduledDate && desiredDaily.time === daily.time) return tasks;
    desiredDaily = daily;
    return enqueue(reconcile);
  },
  consumeAction(): void {
    state.action = null;
  },
};
