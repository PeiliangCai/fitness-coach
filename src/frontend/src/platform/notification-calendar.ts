export interface DailyReminder {
  workoutKey: string;
  scheduledDate: string;
  time: string;
}

export interface DailyWindow {
  first: string;
  last?: string;
  time: string;
}

export const schedulingMarginMs = 1_000;

export function localDay(date: Date): string {
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

export function atLocalTime(day: string, time: string): Date {
  return new Date(`${day}T${time}:00`);
}

function offsetDay(day: string, days: number): string {
  const noon = atLocalTime(day, '12:00');
  noon.setDate(noon.getDate() + days);
  return localDay(noon);
}

export function dailyWindow(reminder: DailyReminder, now: Date, handledDay?: string): DailyWindow | undefined {
  const { scheduledDate, time } = reminder;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(scheduledDate) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time) ||
    localDay(atLocalTime(scheduledDate, '12:00')) !== scheduledDate) return;

  const today = localDay(now);
  const matchesToday = atLocalTime(today, time).getTime() > now.getTime() + schedulingMarginMs;
  const nextClockDay = matchesToday ? today : offsetDay(today, 1);
  const nextAllowedDay = matchesToday && handledDay === today ? offsetDay(today, 1) : nextClockDay;
  const first = scheduledDate > nextAllowedDay ? scheduledDate : nextAllowedDay;
  return { first, last: first === nextClockDay ? undefined : offsetDay(first, 27), time };
}

export function datesIn(window: DailyWindow): string[] {
  const dates: string[] = [];
  for (let day = window.first; window.last && day <= window.last; day = offsetDay(day, 1)) dates.push(day);
  return dates;
}

export function windowElapsedToday(window: DailyWindow | undefined, now: Date): boolean {
  if (!window) return false;
  const day = localDay(now);
  return window.first <= day && (!window.last || day <= window.last) && atLocalTime(day, window.time) <= now;
}
