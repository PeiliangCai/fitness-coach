import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createClient, newId } from '../src/core/client'
import type { CloudRecord, Session } from '../src/core/types'
import { localDate } from '../src/features/records/localDate'
import { profileId, type PlanDay, type Profile, type Workout } from '../src/features/records/types'
import { exerciseChangeRestSeconds, trainingSettingsId, validExerciseChangeRestSeconds, type TrainingSettings } from '../src/features/training/trainingSettings'
import {
  completeSet, currentTraining, isExerciseChangeRest, nextExercise, plannedWorkout, restReminder, restTimer, selectNextExercise, startSet,
} from '../src/features/training/workout'
import { currentWorkoutOverlay } from '../src/features/training/workoutOverlay'
import { AccountStore } from '../src/storage/account-store'

const now = new Date(2026, 11, 3, 10)
const at = (seconds: number) => new Date(now.getTime() + seconds * 1000)
const date = localDate(now)
const day: PlanDay = {
  type: 'train', title: '力量训练', exercises: [
    { id: 'squat', name: '深蹲', sets: 2, repsMin: 7, repsMax: 9, weightKg: 45, restSeconds: 30, progression: '' },
    { id: 'row', name: '划船', sets: 1, repsMin: 10, repsMax: 12, weightKg: 15, restSeconds: 45, progression: '' },
    { id: 'press', name: '推举', sets: 1, repsMin: 8, repsMax: 10, weightKg: 25, restSeconds: 90, progression: '' },
  ],
}
const planned = plannedWorkout('plan', 0, date, day, now)
const [squat, row, press] = planned.exercises

test('接受 0 和可计时的整数秒数，无效的存储值回到默认值', () => {
  assert.equal(exerciseChangeRestSeconds({ exerciseChangeRestSeconds: 0 }), 0)
  assert.equal(exerciseChangeRestSeconds({ exerciseChangeRestSeconds: 75 }), 75)
  for (const value of [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER]) {
    assert.equal(validExerciseChangeRestSeconds(value), false)
    assert.equal(exerciseChangeRestSeconds({ exerciseChangeRestSeconds: value }), 120)
  }
})

test('组间目标沿用动作设置，动作做完后改用换动作目标，休息到点不会开始训练', () => {
  const first = startSet(planned, squat, at(0))
  const within = completeSet(first, 45, 8, at(20), 75)
  assert.equal(within.rest?.targetSeconds, 30)
  assert.equal(isExerciseChangeRest(within), false)
  const second = startSet(within, nextExercise(within)!, at(32))
  assert.equal(second.activeSet?.actualRestSeconds, 15)
  const between = completeSet(second, 45, 8, at(54), 75)
  assert.deepEqual(between.rest, { exerciseId: squat.id, startedAt: at(54).toISOString(), targetSeconds: 75 })
  assert.equal(isExerciseChangeRest(between), true)
  assert.equal(nextExercise(between)?.id, row.id)
  assert.deepEqual(restReminder('workout', between), { workoutId: 'workout', dueAt: at(129).toISOString() })
  assert.deepEqual(restTimer(between, at(129)), { elapsed: 75, seconds: 0, overtime: true })
  assert.equal(between.activeSet, undefined)
  const next = startSet(between, row, at(79))
  assert.equal(next.activeSet?.actualRestSeconds, 28)
  assert.equal(restReminder('workout', next), null)
  const last = startSet(completeSet(next, 15, 10, at(89), 75), press, at(164))
  const finished = completeSet(last, 25, 10, at(181), 75)
  assert.equal(finished.rest, undefined)
  assert.equal(restReminder('workout', finished), null)
})

test('反复点选保留已歇时间，曾到点或新目标已经达到时不会再设提醒，小窗仍显示剩余时间', () => {
  const within = completeSet(startSet(planned, squat, now), 45, 8, at(20))
  const changed = selectNextExercise(within, row.id, at(38), 75)
  assert.deepEqual(restTimer(changed, at(38)), { elapsed: 18, seconds: 57, overtime: false })
  const another = selectNextExercise(changed, press.id, at(40), 75)
  assert.equal(another.rest, changed.rest)
  assert.deepEqual(restReminder('workout', another), restReminder('workout', changed))
  const back = selectNextExercise(another, squat.id, at(41), 75)
  assert.deepEqual(restReminder('workout', back), { workoutId: 'workout', dueAt: at(50).toISOString() })

  const afterDeadline = selectNextExercise(back, row.id, at(51), 75)
  assert.deepEqual(restTimer(afterDeadline, at(51)), { elapsed: 31, seconds: 44, overtime: false })
  assert.equal(restReminder('workout', afterDeadline), null)
  const overlay = currentWorkoutOverlay([{ id: 'workout', data: afterDeadline }], 'owner', at(51).getTime())?.session
  assert.equal(overlay?.ownerScope, 'owner')
  assert.equal(overlay?.exerciseName, row.name)
  assert.equal(overlay?.dueAt, at(95).getTime())
  assert.equal(restReminder('workout', selectNextExercise(afterDeadline, squat.id, at(52), 75)), null)

  const alreadyLongEnough = selectNextExercise(within, row.id, at(38), 10)
  assert.deepEqual(restTimer(alreadyLongEnough, at(38)), { elapsed: 18, seconds: 8, overtime: true })
  assert.equal(restReminder('workout', alreadyLongEnough), null)
  assert.equal(restReminder('workout', selectNextExercise(alreadyLongEnough, squat.id, at(39), 10)), null)
})

test('关闭换动作倒计时不影响两类实际间歇，稍后加练不回溯触发旧倒计时', () => {
  const free: Workout = { date, title: '自由训练', status: 'inProgress', exercises: [
    { id: 'squat', name: '深蹲', targetSets: 1, restSeconds: 30, actualSets: [] },
    { id: 'row', name: '划船', targetSets: 1, restSeconds: 45, actualSets: [] },
  ] }
  const [first, second] = free.exercises
  const defaultRest = completeSet(startSet(free, first, now), 45, 8, at(20))
  assert.equal(defaultRest.rest?.targetSeconds, 120)
  const knownNext = completeSet(startSet(free, first, now), 45, 8, at(20), 0)
  assert.equal(nextExercise(knownNext)?.id, second.id)
  assert.equal(restTimer(knownNext, at(40)), undefined)
  assert.equal(restReminder('workout', knownNext), null)
  assert.equal(currentTraining([{ id: 'workout', data: knownNext }], at(40).getTime()), undefined)
  assert.equal(startSet(knownNext, second, at(40)).activeSet?.actualRestSeconds, 23)

  const onlyFirst = { ...free, exercises: [first] }
  const completed = completeSet(startSet(onlyFirst, first, now), 45, 8, at(20), 75)
  assert.equal(completed.rest, undefined)
  const added = { ...completed, exercises: [...completed.exercises, second] }
  assert.equal(selectNextExercise(added, second.id, at(180), 75).rest, undefined)

  const within = completeSet(startSet(planned, squat, now), 45, 8, at(20), 0)
  assert.equal(within.rest?.targetSeconds, 30)
  assert.equal(startSet(within, squat, at(28)).activeSet?.actualRestSeconds, 11)
  assert.equal(restTimer(selectNextExercise(within, row.id, at(28), 0), at(28)), undefined)
})

test('休息设置通过既有 profile 协议同步，独立于旧个人资料与其他账号', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: at(25) })
  const account: Session = { userId: 'one', token: 'one-token', phone: '+8619800000001' }
  const second: Session = { userId: 'two', token: 'two-token', phone: '+8619800000002' }
  const name = newId()
  const store = new AccountStore(name)
  const first = createClient({ store, online: () => false, background: false })
  t.after(() => first.dispose())
  await store.setSession(undefined, account)
  const profile: CloudRecord = { id: profileId, kind: 'profile', data: { nickname: '旧资料', reminderTime: '18:30' }, version: 1, deleted: false }
  const initial = completeSet(startSet(planned, squat, at(0)), 45, 8, at(20))
  const workout: CloudRecord = { id: 'workout', kind: 'workout', data: initial, version: 1, deleted: false }
  await store.merge(account, [profile, workout])
  await first.initialize()
  const settings = () => first.get<TrainingSettings>('profile', trainingSettingsId)?.data
  assert.equal(exerciseChangeRestSeconds(settings()), 120)
  await first.saveMany([{ kind: 'profile', id: trainingSettingsId, data: { exerciseChangeRestSeconds: 75 } }], account.userId)
  assert.deepEqual(first.get<Profile>('profile', profileId)?.data, profile.data)
  const notice = await first.prepareWorkout(workout.id, { date, exerciseId: row.id })
  assert.deepEqual(notice, { workoutId: workout.id, dueAt: at(95).toISOString() })
  assert.equal(await first.prepareWorkout(workout.id, { date, exerciseId: press.id }), undefined)
  assert.equal(first.get<Workout>('workout', workout.id)?.data.rest?.startedAt, at(20).toISOString())

  const { mutations } = await store.claim(account)
  const synced: CloudRecord[] = mutations.map(({ id, kind, data, baseVersion }) => ({
    id, kind, data, version: baseVersion + 1, deleted: false,
  }))
  const reopened = createClient({ store: new AccountStore(name), online: () => false, background: false })
  t.after(() => reopened.dispose())
  await reopened.initialize()
  assert.equal(exerciseChangeRestSeconds(reopened.get<TrainingSettings>('profile', trainingSettingsId)?.data), 75)
  assert.deepEqual(restReminder(workout.id, reopened.get<Workout>('workout', workout.id)!.data), notice)

  const otherStore = new AccountStore(newId())
  const otherClient = createClient({ store: otherStore, online: () => false, background: false })
  t.after(() => otherClient.dispose())
  await otherStore.setSession(undefined, account)
  await otherStore.merge(account, [profile, ...synced])
  await otherClient.initialize()
  assert.equal(exerciseChangeRestSeconds(otherClient.get<TrainingSettings>('profile', trainingSettingsId)?.data), 75)
  assert.equal(nextExercise(otherClient.get<Workout>('workout', workout.id)!.data)?.id, press.id)
  const switched = createClient({ store: new AccountStore(name), online: () => false, background: false })
  t.after(() => switched.dispose())
  await store.setSession(account, second)
  await switched.initialize()
  assert.equal(exerciseChangeRestSeconds(switched.get<TrainingSettings>('profile', trainingSettingsId)?.data), 120)
  assert.equal(switched.get<Profile>('profile', profileId), undefined)
  assert.equal(switched.get<Workout>('workout', workout.id), undefined)
})
