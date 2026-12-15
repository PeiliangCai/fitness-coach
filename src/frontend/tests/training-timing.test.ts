import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createClient, newId } from '../src/core/client'
import type { Session } from '../src/core/types'
import { localDate } from '../src/features/records/localDate'
import type { ActualSet, Workout, WorkoutExercise } from '../src/features/records/types'
import { recordedWorkoutTiming, trainingSecondsOnDate } from '../src/features/training/trainingTiming'
import { appendSet, cancelSet, completeSet, currentTraining, startSet } from '../src/features/training/workout'
import { AccountStore } from '../src/storage/account-store'

const day = '2026-12-03'
const tomorrow = '2026-12-04'
const at = (clock: string, date = day) => new Date(`${date}T${clock}`)
const actualSet = (start: Date, end: Date): ActualSet => ({
  date: localDate(end), startedAt: start.toISOString(), completedAt: end.toISOString(), weightKg: 20, reps: 10,
})
const exercise = (id: string, targetSets = 1): WorkoutExercise => ({
  id, name: id === 'row' ? '划船' : '深蹲', targetSets, restSeconds: 90, actualSets: [],
})
const squat = exercise('squat')
const row = exercise('row')
const blank: Workout = {
  date: day, lastActionDate: day, startedAt: at('16:00:00').toISOString(),
  title: '力量训练', status: 'inProgress', exercises: [squat, row],
}

test('打开页面、未完成的组和完成后的等待不计时，换动作与取消重做保留实测区间', () => {
  const first = startSet(blank, squat, at('17:00:00'))
  assert.equal(first.activeSet?.startedAt, at('17:00:03').toISOString())
  assert.equal(first.activeSet?.intervalStartedAt, null)
  assert.equal(currentTraining([{ id: 'first', data: first }], at('17:00:01').getTime())?.id, 'first')
  assert.equal(trainingSecondsOnDate(recordedWorkoutTiming(first).spans, day), undefined)

  const completedFirst = completeSet(first, 20, 10, at('17:00:24'))
  const abandonedSet = startSet(completedFirst, row, at('17:01:20'))
  const canceled = cancelSet(abandonedSet, at('17:01:25'))
  const second = startSet(canceled, row, at('17:02:00'))
  assert.equal(second.activeSet?.actualRestSeconds, 99)
  assert.equal(second.activeSet?.intervalStartedAt, at('17:00:24').toISOString())
  assert.equal(trainingSecondsOnDate(recordedWorkoutTiming(second).spans, day), 21)

  const finishedSets = completeSet(second, 10, 11, at('17:02:20'))
  const neverFinished = recordedWorkoutTiming(finishedSets)
  const finishedLater = recordedWorkoutTiming({ ...finishedSets, status: 'complete', completedAt: at('22:20:00').toISOString() })
  assert.deepEqual(neverFinished.spans, finishedLater.spans)
  assert.equal(trainingSecondsOnDate(neverFinished.spans, day), 137)
  assert.deepEqual(neverFinished.sets.get(finishedSets.exercises[0].actualSets[0]), {
    durationSeconds: 21, intervalSeconds: undefined, firstInSession: true,
  })
  assert.deepEqual(neverFinished.sets.get(finishedSets.exercises[1].actualSets[0]), {
    durationSeconds: 17, intervalSeconds: 99,
  })
})

test('同日独立场次累加，补记与重复的同步副本不重复累加', () => {
  const morningSet = actualSet(at('08:00:00'), at('08:00:19'))
  const eveningSet = actualSet(at('19:10:00'), at('19:10:21'))
  const manual: ActualSet = { date: day, weightKg: 30, reps: 5, actualRestSeconds: 3600, manual: true }
  const morning = appendSet(appendSet(blank, squat.id, morningSet), squat.id, manual)
  const evening = appendSet(blank, row.id, eveningSet)
  const morningTiming = recordedWorkoutTiming(morning)
  const eveningTiming = recordedWorkoutTiming(evening)
  assert.deepEqual(morningTiming.sets.get(manual), { intervalSeconds: 3600 })
  assert.equal(trainingSecondsOnDate([...morningTiming.spans, ...morningTiming.spans, ...eveningTiming.spans], day), 40)
  assert.equal(trainingSecondsOnDate([...morningTiming.spans, ...eveningTiming.spans], tomorrow), undefined)
})

test('长间隔原样保留，预备计入组前间歇，零秒组仍然有计时', () => {
  const morning = completeSet(startSet(blank, squat, at('08:00:00')), 20, 10, at('08:00:12'))
  const evening = startSet(morning, row, at('19:10:00'))
  const finish = completeSet(evening, 10, 12, at('19:10:03'))
  const zero = completeSet(startSet(finish, row, at('19:10:03')), 10, 13, at('19:10:06'))
  const measured = recordedWorkoutTiming(zero)
  assert.equal(trainingSecondsOnDate(measured.spans, day), 40_203)
  assert.deepEqual(measured.sets.get(zero.exercises[1].actualSets[0]), { durationSeconds: 0, intervalSeconds: 40_191 })
  assert.deepEqual(measured.sets.get(zero.exercises[1].actualSets[1]), { durationSeconds: 0, intervalSeconds: 3 })
})

test('跨午夜的真实组与连续间隔按本地午夜切片，顺延和隔日空档各自断开', () => {
  const began = at('23:58:00')
  const completed = at('23:59:00')
  const nextDay = at('00:03:00', tomorrow)
  const first = completeSet(startSet(blank, squat, began), 20, 10, completed)
  const next = startSet(first, row, nextDay, began.getTime())
  assert.equal(next.activeSet?.actualRestSeconds, 243)
  const reopenedAfterMidnight = { ...first, lastActionDate: tomorrow }
  assert.equal(startSet(reopenedAfterMidnight, row, nextDay, nextDay.getTime()).activeSet?.actualRestSeconds, 243)
  const continued = completeSet(next, 20, 10, at('00:03:30', tomorrow))
  const timing = recordedWorkoutTiming(continued)
  assert.equal(trainingSecondsOnDate(timing.spans, day), 117)
  assert.equal(trainingSecondsOnDate(timing.spans, tomorrow), 210)

  const pauseBeforeNextDay = { ...first, timingInterrupted: true as const }
  assert.equal(startSet(pauseBeforeNextDay, row, nextDay, began.getTime()).activeSet?.intervalStartedAt, null)
  const muchLater = at('15:00:00', tomorrow)
  assert.equal(startSet(first, row, muchLater, muchLater.getTime()).activeSet?.intervalStartedAt, null)

  const inSet = startSet(blank, squat, at('23:59:55.250'))
  const acrossDay = completeSet(inSet, 20, 10, at('00:00:02.750', tomorrow))
  const crossesMidnight = recordedWorkoutTiming(acrossDay)
  assert.equal(trainingSecondsOnDate(crossesMidnight.spans, day), 1)
  assert.equal(trainingSecondsOnDate(crossesMidnight.spans, tomorrow), 2)
  assert.equal(crossesMidnight.sets.get(acrossDay.exercises[0].actualSets[0])?.durationSeconds, 4)
})

test('旧记录沿用明确间隔并可推算同场同日的动作间隔，隔夜缺少衔接不会算一晚', () => {
  const first = actualSet(at('08:00:00'), at('08:00:15'))
  const second = actualSet(at('08:02:00'), at('08:02:20'))
  const missingStart = { date: day, completedAt: at('08:03:00').toISOString(), weightKg: 20, reps: 10 }
  const oldOvernight = { ...actualSet(at('00:04:00', tomorrow), at('00:04:20', tomorrow)), actualRestSeconds: 57_660 }
  const data: Workout = {
    ...blank, exercises: [{ ...squat, actualSets: [first, missingStart] }, { ...row, actualSets: [second, oldOvernight] }],
  }
  const timing = recordedWorkoutTiming(data)
  assert.deepEqual(timing.sets.get(second), { durationSeconds: 20, intervalSeconds: 105 })
  assert.equal(timing.sets.get(missingStart)?.durationSeconds, undefined)
  assert.equal(timing.sets.get(oldOvernight)?.intervalSeconds, 57_660)
  assert.equal(trainingSecondsOnDate(timing.spans, day), 140)
  assert.equal(trainingSecondsOnDate(timing.spans, tomorrow), 20)
})

test('旧组的独立间隔秒数仅展示，200 毫秒组作为零秒保留在当天', () => {
  const start = at('09:00:00.000')
  const end = at('09:00:00.200')
  const old = { ...actualSet(start, end), actualRestSeconds: 90 }
  const timing = recordedWorkoutTiming(appendSet(blank, squat.id, old))
  assert.equal(timing.spans[0].start, start.getTime())
  assert.equal(timing.spans[0].end, end.getTime())
  assert.equal(trainingSecondsOnDate(timing.spans, day), 0)
  assert.deepEqual(timing.sets.get(old), { durationSeconds: 0, intervalSeconds: 90 })
})

test('离线的第二个窗口不能用旧快照结束或覆盖另一个窗口开始的组', async (t) => {
  const account: Session = { userId: 'timing-fixture', token: 'timing-token', phone: '+8619800000001' }
  const database = newId()
  const store = new AccountStore(database)
  const first = createClient({ store, online: () => false, background: false })
  const other = createClient({ store: new AccountStore(database), online: () => false, background: false })
  t.after(() => { first.dispose(); other.dispose() })
  await store.setSession(undefined, account)
  await first.initialize()
  await first.prepareWorkout('test', { date: day, initial: blank })
  await other.initialize()

  const expected = other.get<Workout>('workout', 'test')!.data
  const working = startSet(expected, squat, at('18:00:00'))
  await first.saveMany([{ kind: 'workout', id: 'test', data: working, expected }])
  await assert.rejects(other.saveMany([
    { kind: 'profile', id: 'main', data: { name: 'must not be saved' } },
    { kind: 'workout', id: 'test', data: { ...expected, status: 'complete' }, expected },
  ]), /训练记录已在其他窗口更新/)
  assert.equal(other.get<Workout>('workout', 'test')?.data.activeSet?.startedAt, working.activeSet?.startedAt)
  assert.equal(other.get('profile', 'main'), undefined)
})
