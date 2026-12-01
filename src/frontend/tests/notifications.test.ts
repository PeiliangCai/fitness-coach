import assert from 'node:assert/strict';
import test from 'node:test';
import { datesIn, dailyWindow, windowElapsedToday } from '../src/platform/notification-calendar';

test('每天提醒跳过已错过的时间和同一天已经安排的提醒', () => {
  const reminder = { workoutKey: 'plan:0', scheduledDate: '2026-11-26', time: '19:00' };
  const now = new Date(2026, 11, 1, 20, 30);
  const window = dailyWindow(reminder, now);
  assert.equal(window?.first, '2026-12-02');
  assert.equal(window?.last, undefined);
  assert.equal(windowElapsedToday({ first: '2026-11-26', time: '19:00' }, now), true);
  const changed = dailyWindow({ ...reminder, time: '22:00' }, now, '2026-12-01');
  assert.equal(changed?.first, '2026-12-02');
  assert.equal(changed && datesIn(changed).length, 28);
});

test('未来训练日期之前不创建待办提醒', () => {
  const reminder = { workoutKey: 'plan:0', scheduledDate: '2026-12-05', time: '07:30' };
  const now = new Date(2026, 11, 1, 10, 0);
  const window = dailyWindow(reminder, now);
  assert.equal(window?.first, '2026-12-05');
  assert.equal(window && datesIn(window)[0], '2026-12-05');
  assert.equal(windowElapsedToday(window, now), false);
});
