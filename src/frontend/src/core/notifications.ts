import { Capacitor } from '@capacitor/core';
import type { PermissionState } from '@capacitor/core';
import { LocalNotifications } from '@capacitor/local-notifications';
import type { LocalNotificationSchema } from '@capacitor/local-notifications';
import { reactive, shallowReadonly } from 'vue';
import { atLocalTime, dailyWindow, datesIn, localDay, schedulingMarginMs, windowElapsedToday } from '../platform/notification-calendar';
import type { DailyReminder, DailyWindow } from '../platform/notification-calendar';

interface RestReminder {
  workoutId: string;
  dueAt: string;
}

type NotificationPermission = PermissionState | 'unknown' | 'unsupported';

interface NotificationAction {
  kind: 'rest' | 'daily';
  key: string;
}

interface NoticeData extends NotificationAction {
  app: 'fitness-coach';
  owner: string;
  stamp: string;
  day?: string;
  exact?: boolean;
}

interface DailyHistory {
  handledDay?: string;
  window?: DailyWindow;
}

const native = Capacitor.isNativePlatform();
const android = Capacitor.getPlatform() === 'android';
const state = reactive<{
  permission: NotificationPermission;
  exactPermission: NotificationPermission;
  action: NotificationAction | null;
  error: string | null;
}>({ permission: native ? 'unknown' : 'unsupported', exactPermission: android ? 'unknown' : 'unsupported', action: null, error: null });

let account: string | null = null;
let desiredRest: RestReminder | null | undefined;
let desiredDaily: DailyReminder | null | undefined;
let handledRest: string | undefined;
let start: Promise<unknown> | undefined;
let tasks = Promise.resolve();

function notice(value: unknown): NoticeData | undefined {
  if (!value || typeof value !== 'object') return;
  const item = value as Partial<NoticeData>;
  if (item.app === 'fitness-coach' && (item.kind === 'rest' || item.kind === 'daily') &&
    typeof item.owner === 'string' && typeof item.key === 'string' && typeof item.stamp === 'string') return item as NoticeData;
}

function enqueue(task: () => Promise<void>): Promise<void> {
  if (!native) return Promise.resolve();
  tasks = tasks.then(task).catch(() => { state.error = '无法安排系统提醒，请检查通知设置。'; });
  return tasks;
}

function historyKey(userId: string): string {
  return `fitness-coach.daily.${userId}`;
}

function readHistory(userId: string): DailyHistory {
  try {
    return JSON.parse(localStorage.getItem(historyKey(userId)) ?? '{}') as DailyHistory;
  } catch {
    return {};
  }
}

function saveHistory(userId: string, history: DailyHistory): void {
  localStorage.setItem(historyKey(userId), JSON.stringify(history));
}

function notificationId(data: NoticeData): number {
  const key = [data.owner, data.kind, data.key, data.stamp, data.day].join('|');
  let hash = 17;
  for (let i = 0; i < key.length; i++) hash = Math.imul(hash, 31) + key.charCodeAt(i) | 0;
  return (hash & 0x3fff_ffff) + 1;
}

function buildNotice(extra: NoticeData, schedule: LocalNotificationSchema['schedule'], exact: boolean): LocalNotificationSchema {
  const rest = extra.kind === 'rest';
  return {
    id: notificationId(extra), extra, schedule, isExactNotification: exact, foreground: true,
    title: rest ? '组间休息结束' : '训练待办',
    body: rest ? '准备好后，打开应用开始下一组。' : '打开应用开始、继续训练或请假。',
    channelId: android ? (rest ? 'training-rest' : 'daily-training') : undefined,
  };
}

async function prepare(): Promise<void> {
  start ??= (async () => {
    if (android) {
      await Promise.allSettled([
        LocalNotifications.createChannel({ id: 'training-rest', name: '组间休息', importance: 4, vibration: true, visibility: 0 }),
        LocalNotifications.createChannel({ id: 'daily-training', name: '训练待办', importance: 3, vibration: true, visibility: 0 }),
      ]);
    }
    await LocalNotifications.addListener('localNotificationActionPerformed', ({ notification }) => {
      const extra = notice(notification.extra);
      if (!extra || extra.owner !== account) return;
      state.action = { key: extra.key, kind: extra.kind };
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
  const display = await LocalNotifications.checkPermissions();
  state.permission = display.display;
  if (android) {
    const exact = await LocalNotifications.checkExactNotificationSetting().catch(() => undefined);
    state.exactPermission = exact?.exact_alarm ?? 'unknown';
  }
}

async function reconcile(): Promise<void> {
  await prepare();
  await currentPermission();
  const owner = account;
  const rest = desiredRest;
  const daily = desiredDaily;
  const [{ notifications: pending }, { notifications: delivered }] = await Promise.all([
    LocalNotifications.getPending(), LocalNotifications.getAll({ state: 'TRIGGERED' }),
  ]);
  const now = new Date();
  const ownerAllowed = owner && state.permission === 'granted' ? owner : null;
  const exact = state.exactPermission === 'granted';
  const next: LocalNotificationSchema[] = [];
  let dailyStamp: string | undefined;
  let nextWindow: DailyWindow | undefined;
  let history: DailyHistory | undefined;
  const restStamp = rest ? `${rest.workoutId}|${rest.dueAt}` : undefined;

  if (ownerAllowed && rest && restStamp && restStamp !== handledRest) {
    const at = new Date(rest.dueAt);
    if (at.getTime() > now.getTime() + schedulingMarginMs) {
      const extra: NoticeData = { app: 'fitness-coach', owner: ownerAllowed, kind: 'rest', key: rest.workoutId, stamp: restStamp, exact };
      next.push(buildNotice(extra, { at, allowWhileIdle: true }, exact));
    }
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

  if (owner !== account || rest !== desiredRest || daily !== desiredDaily) return;
  const nextIds = new Set(next.map(({ id }) => id));
  const removePending = pending.filter((item) => {
    const extra = notice(item.extra);
    if (!extra) return false;
    if (extra.owner !== ownerAllowed) return true;
    if ((extra.kind === 'rest' && rest === undefined) || (extra.kind === 'daily' && daily === undefined)) return false;
    if (extra.kind === 'rest' && extra.exact !== exact) return true;
    return !nextIds.has(item.id);
  });
  const removeDelivered = delivered.filter((item) => {
    const extra = notice(item.extra);
    if (!extra) return false;
    if (extra.owner !== ownerAllowed) return true;
    if (extra.kind === 'rest') return rest !== undefined && (extra.stamp !== restStamp || extra.stamp === handledRest);
    return daily !== undefined && extra.stamp !== dailyStamp;
  });
  if (removePending.length) {
    await LocalNotifications.cancel({ notifications: removePending.map(({ id }) => ({ id })) });
  }
  if (removeDelivered.length) {
    await LocalNotifications.removeDeliveredNotificationsById({ ids: removeDelivered.map(({ id }) => id) });
  }
  if (owner !== account || rest !== desiredRest || daily !== desiredDaily) return;

  const pendingIds = new Set(pending.map(({ id }) => id));
  for (const { id } of removePending) pendingIds.delete(id);
  const add = next.filter(({ id, schedule }) => !pendingIds.has(id) &&
    (!schedule?.at || schedule.at.getTime() > Date.now() + schedulingMarginMs));
  if (add.length) await LocalNotifications.schedule({ notifications: add });

  if (history && owner) saveHistory(owner, { handledDay: history.handledDay, window: nextWindow });
  state.error = null;
}

export const notifications = {
  state: shallowReadonly(state),
  bindAccount(userId: string | null): Promise<void> {
    if (userId !== account) {
      account = userId;
      desiredRest = userId ? undefined : null;
      desiredDaily = userId ? undefined : null;
      handledRest = undefined;
      state.action = null;
    }
    return enqueue(reconcile);
  },
  refresh(): Promise<void> {
    return enqueue(reconcile);
  },
  async requestPermission(): Promise<NotificationPermission> {
    if (!native) return state.permission;
    const result = await LocalNotifications.requestPermissions();
    state.permission = result.display;
    await enqueue(reconcile);
    return state.permission;
  },
  async requestExactPermission(): Promise<NotificationPermission> {
    if (!android) return state.exactPermission;
    const result = await LocalNotifications.changeExactNotificationSetting();
    state.exactPermission = result.exact_alarm;
    await enqueue(reconcile);
    return state.exactPermission;
  },
  setRest(rest: RestReminder | null): Promise<void> {
    if (rest === desiredRest || rest && desiredRest?.workoutId === rest.workoutId && desiredRest.dueAt === rest.dueAt) return tasks;
    desiredRest = rest;
    return enqueue(reconcile);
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
