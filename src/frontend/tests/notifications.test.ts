import assert from 'node:assert/strict';
import test from 'node:test';
import type { Workout } from '../src/features/records/types';
import { cancelSet, completeSet, endRestEarly, restReminder, restTimer, selectNextExercise, startSet } from '../src/features/training/workout';
import { datesIn, dailyWindow, windowElapsedToday } from '../src/platform/notification-calendar';
import { createRestClock } from '../src/platform/rest-alert';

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

test('还有下一组且休息时长为正数时会安排提醒', () => {
  const now = new Date('2026-12-03T07:00:00.000Z');
  const exercise = { id: 'squat', name: '深蹲', targetSets: 2, restSeconds: 15, actualSets: [] };
  const workout: Workout = { date: '2026-12-03', title: '自由训练', status: 'inProgress', exercises: [exercise] };
  const active = startSet(workout, exercise, now);
  assert.equal(completeSet(active, 30, 10, new Date(now.getTime() + 2_999)), active);
  const resting = completeSet(active, 30, 10, new Date(now.getTime() + 3_000));
  const due = new Date(now.getTime() + 18_000);
  assert.equal(resting.exercises[0].actualSets.length, 1);
  assert.deepEqual(restReminder('workout', resting), { workoutId: 'workout', dueAt: due.toISOString() });
  assert.deepEqual(restTimer(resting, new Date(due.getTime() + 3_000)), { elapsed: 18, overtime: true, seconds: 3 });
  assert.equal(restReminder('workout', { ...resting, pausedUntil: '2026-12-04' }), null);
  assert.equal(restReminder('workout', { ...resting, status: 'complete' }), null);
  assert.equal(restReminder('workout', { ...resting, rest: { ...resting.rest!, targetSeconds: 0 } }), null);
  const next = startSet(resting, resting.exercises[0], new Date(now.getTime() + 9_000));
  assert.equal(restReminder('workout', next), null);
  const canceled = cancelSet(next, new Date(now.getTime() + 10_000));
  assert.deepEqual(restReminder('workout', canceled), restReminder('workout', resting));
  assert.equal(canceled.exercises[0].actualSets.length, 1);
  const final = completeSet(next, 30, 10, due);
  assert.equal(restReminder('workout', final), null);
  assert.equal(final.exercises[0].actualSets.length, 2);
  const late = startSet(resting, resting.exercises[0], new Date(due.getTime() - 1));
  assert.equal(restReminder('workout', cancelSet(late, due)), null);
});

test('提前结束普通组间休息会取消提醒，保留实际组前时长并等待用户开练', () => {
  const now = new Date('2026-12-03T07:00:00.000Z');
  const at = (seconds: number) => new Date(now.getTime() + seconds * 1000);
  const squat = { id: 'squat', name: '深蹲', targetSets: 2, restSeconds: 30, actualSets: [] };
  const row = { id: 'row', name: '划船', targetSets: 2, restSeconds: 60, actualSets: [] };
  const workout: Workout = { date: '2026-12-03', title: '自由训练', status: 'inProgress', exercises: [squat, row] };
  const resting = completeSet(startSet(workout, squat, now), 30, 10, at(5));
  assert.equal(endRestEarly(resting, at(35)), resting);
  const ended = endRestEarly(resting, at(12));
  assert.equal(ended.rest?.endedEarlyAt, at(12).toISOString());
  assert.equal(ended.activeSet, undefined);
  assert.equal(restReminder('workout', ended), null);
  assert.equal(restTimer(ended, at(13)), undefined);
  const switched = selectNextExercise(ended, row.id, at(14));
  assert.equal(switched.nextExerciseId, row.id);
  assert.equal(restReminder('workout', switched), null);
  const next = startSet(switched, row, at(16));
  assert.equal(next.activeSet?.actualRestSeconds, 14);
  assert.equal(restReminder('workout', cancelSet(next, at(17))), null);
});

test('前台休息到点只触发一次，提前推进会撤销', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000 });
  const alerts: string[] = [];
  const clock = createRestClock(({ workoutId }) => alerts.push(workoutId));
  const first = { workoutId: 'first', dueAt: new Date(4_000).toISOString() };
  clock.set(first);
  t.mock.timers.tick(2_000);
  assert.deepEqual(alerts, []);
  t.mock.timers.tick(1_000);
  assert.deepEqual(alerts, ['first']);
  clock.set({ ...first });
  clock.setForeground(false);
  clock.setForeground(true);
  clock.set({ workoutId: 'second', dueAt: new Date(8_000).toISOString() });
  clock.set(null);
  t.mock.timers.tick(5_000);
  assert.deepEqual(alerts, ['first']);
});

test('前台回归和冷启动不会补响过期休息，未来休息仍可正常到点', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 3_000 });
  const alerts: string[] = [];
  const clock = createRestClock(({ workoutId }) => alerts.push(workoutId));
  clock.set({ workoutId: 'reopened', dueAt: new Date(2_900).toISOString() });
  clock.set({ workoutId: 'background', dueAt: new Date(4_000).toISOString() });
  clock.setForeground(false);
  t.mock.timers.tick(1_300);
  clock.setForeground(true);
  t.mock.timers.tick(1_000);
  assert.deepEqual(alerts, []);
  clock.set({ workoutId: 'future', dueAt: new Date(7_000).toISOString() });
  t.mock.timers.tick(1_700);
  assert.deepEqual(alerts, ['future']);
});
