import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createClient, newId } from '../src/core/client'
import type { CloudRecord, Session } from '../src/core/types'
import type { Plan, PlanDay, Workout } from '../src/features/records/types'
import {
  appendSet, completeSet, nextExercise, plannedWorkout, restReminder, restTimer, schedulePosition, selectNextExercise, startSet,
} from '../src/features/training/workout'
import { currentWorkoutOverlay } from '../src/features/training/workoutOverlay'
import { AccountStore } from '../src/storage/account-store'

const today = '2026-12-03'
const now = new Date(today + 'T10:00:00Z')
const at = (seconds: number) => new Date(now.getTime() + seconds * 1000)
const day: PlanDay = {
  type: 'train', title: '力量训练', exercises: [
    { id: 'squat', name: '深蹲', sets: 1, repsMin: 7, repsMax: 9, weightKg: 45, restSeconds: 60, progression: '' },
    { id: 'row', name: '划船', sets: 2, repsMin: 10, repsMax: 12, weightKg: 15, restSeconds: 45, progression: '' },
    { id: 'press', name: '推举', sets: 2, repsMin: 8, repsMax: 10, weightKg: 25, restSeconds: 90, progression: '' },
  ],
}
const plan: Plan = { name: '力量计划', active: true, startDate: today, scheduledDate: today, cursor: 0, days: [day, day] }
const initial = plannedWorkout('plan', 0, today, day, now)
const [squat, row, press] = initial.exercises
const actual = { date: today, weightKg: 25, reps: 9 }

test('直接选第三个动作并在组间切换，计时、窗口与实练分别使用对应动作', () => {
  const chosen = selectNextExercise(initial, press.id)
  assert.equal(nextExercise(chosen)?.id, press.id)
  assert.equal(chosen.exercises, initial.exercises)
  assert.equal(chosen.activeSet, undefined)
  const working = startSet(chosen, press, now)
  assert.equal(selectNextExercise(working, squat.id), working)
  assert.equal(startSet(working, squat, at(10)), working)
  assert.equal(currentWorkoutOverlay([{ id: 'workout', data: working }], 'owner', at(3).getTime())?.session.exerciseName, press.name)

  const resting = completeSet(working, 26, 9, at(20))
  assert.equal(nextExercise(resting)?.id, press.id)
  const switched = selectNextExercise(resting, squat.id, at(59))
  assert.equal(switched.rest?.startedAt, resting.rest?.startedAt)
  assert.equal(switched.rest?.exerciseId, press.id)
  assert.equal(switched.activeSet, undefined)
  assert.deepEqual(restTimer(switched, at(59)), { elapsed: 39, seconds: 81, overtime: false })
  assert.deepEqual(restTimer(switched, at(145)), { elapsed: 125, seconds: 5, overtime: true })
  assert.deepEqual(restReminder('workout', switched), { workoutId: 'workout', dueAt: at(140).toISOString() })
  const overlay = currentWorkoutOverlay([{ id: 'workout', data: switched }], 'owner', at(59).getTime())?.session
  assert.equal(overlay?.exerciseName, squat.name)
  assert.equal(overlay?.setNumber, 1)
  assert.equal(overlay?.startedAt, at(20).getTime())
  assert.equal(overlay?.dueAt, at(140).getTime())

  const afterRest = startSet(switched, squat, at(115))
  assert.equal(afterRest.activeSet?.exerciseId, squat.id)
  assert.equal(afterRest.activeSet?.actualRestSeconds, 98)
  assert.equal(afterRest.rest, undefined)
  const recorded = completeSet(afterRest, 47, 8, at(130))
  assert.equal(recorded.exercises[0].actualSets[0].actualRestSeconds, 98)
  assert.equal(recorded.exercises[2].actualSets[0].weightKg, 26)
  assert.equal(recorded.exercises[2].actualSets[0].actualRestSeconds, undefined)
  assert.equal(nextExercise(recorded)?.id, row.id)
  assert.equal(nextExercise(selectNextExercise(recorded, press.id))?.actualSets.length, 1)
  assert.deepEqual(schedulePosition('plan', plan, [{ id: 'workout', data: { ...recorded, status: 'complete' } }], today), {
    day, cursor: 1, scheduledDate: '2026-12-04',
  })
  assert.equal(nextExercise(plannedWorkout('plan', 1, '2026-12-04', day, at(130)))?.id, squat.id)
})

test('兼容无点选的旧记录、完成后的补练、补记以及无效的动作 ID', () => {
  assert.equal(nextExercise(initial)?.id, squat.id)
  assert.equal(selectNextExercise(initial, 'unknown'), initial)
  assert.equal(startSet(initial, { ...press, id: 'unknown' }, now), initial)
  const chosen = selectNextExercise(initial, squat.id)
  const logged = appendSet(chosen, squat.id, { ...actual, manual: true })
  assert.equal(logged.nextExerciseId, undefined)
  assert.equal(nextExercise({ ...logged, nextExerciseId: squat.id })?.id, row.id)
  assert.equal(nextExercise({ ...logged, nextExerciseId: 'unknown' })?.id, row.id)
  assert.equal(selectNextExercise(logged, squat.id), logged)
  const extra = startSet(selectNextExercise(logged, press.id), squat, now)
  assert.equal(extra.activeSet?.exerciseId, squat.id)
  assert.equal(nextExercise(completeSet(extra, 20, 8, at(30)))?.id, press.id)
  const finished = { ...initial, status: 'complete' } as const
  assert.equal(selectNextExercise(finished, press.id), finished)
  const free: Workout = { ...initial, title: '自由训练', exercises: [squat, row].map(({ planned, ...exercise }) => ({
    ...exercise, targetSets: planned?.sets,
  })) }
  assert.equal(nextExercise(selectNextExercise(free, row.id))?.id, row.id)
})

test('离线选择重开后保留，经现有同步往返，旧视图无法覆盖其他客户端开始的组', async (t) => {
  const account: Session = { userId: 'fixture-user', token: 'fixture-token', phone: '+8619800000001' }
  const name = newId()
  const firstStore = new AccountStore(name)
  const first = createClient({ store: firstStore, online: () => false, background: false })
  t.after(() => first.dispose())
  await firstStore.setSession(undefined, account)
  await first.initialize()
  await first.prepareWorkout('plan-0', { date: today, exerciseId: press.id, initial })
  const reopenedStore = new AccountStore(name)
  const reopened = createClient({ store: reopenedStore, online: () => false, background: false })
  t.after(() => reopened.dispose())
  await reopened.initialize()
  assert.equal(reopened.get<Workout>('workout', 'plan-0')?.data.nextExerciseId, press.id)

  const [mutation] = (await firstStore.claim(account)).mutations
  assert.equal(mutation.kind, 'workout')
  assert.equal(mutation.baseVersion, 0)
  const cloud: CloudRecord = { id: 'plan-0', kind: 'workout', data: mutation.data, version: 1, deleted: false }
  await firstStore.acknowledge(account, [{ operationId: mutation.operationId, status: 'applied', record: cloud }])
  const otherStore = new AccountStore(newId())
  const other = createClient({ store: otherStore, online: () => false, background: false })
  t.after(() => other.dispose())
  await otherStore.setSession(undefined, account)
  await otherStore.merge(account, [cloud])
  await other.initialize()
  const synced = other.get<Workout>('workout', 'plan-0')!.data
  assert.equal(nextExercise(synced)?.id, press.id)
  assert.deepEqual(synced.exercises, initial.exercises)

  const activeWorkout: Workout = JSON.parse(JSON.stringify(startSet(synced, press, now)))
  await reopenedStore.merge(account, [{ ...cloud, version: 2, data: activeWorkout }])
  assert.equal(reopened.get<Workout>('workout', 'plan-0')?.data.activeSet, undefined)
  await reopened.prepareWorkout('plan-0', { date: today, exerciseId: squat.id, initial })
  assert.deepEqual(reopened.get<Workout>('workout', 'plan-0')?.data, activeWorkout)
  assert.equal(reopened.state.pending, 0)
})
