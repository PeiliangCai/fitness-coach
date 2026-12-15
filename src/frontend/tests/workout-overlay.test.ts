import assert from 'node:assert/strict'
import { setImmediate as settled } from 'node:timers/promises'
import test from 'node:test'
import { ref } from 'vue'
import type { Workout, WorkoutExercise } from '../src/features/records/types'
import { useWorkoutOverlay } from '../src/features/training/useWorkoutOverlay'
import { completeSet, restRecoveryGrace, startSet, trainingRecoveryWindow } from '../src/features/training/workout'
import { currentWorkoutOverlay } from '../src/features/training/workoutOverlay'
import { createWorkoutOverlaySync, type WorkoutOverlayBridge, type WorkoutOverlayOpen, type WorkoutOverlayPlatform,
  type WorkoutOverlaySession, type WorkoutOverlayStatus } from '../src/platform/workout-overlay'

const now = Date.parse('2026-12-03T10:00:00Z')
const ownerA = 'endpoint:user-a'
const ownerB = 'endpoint:user-b'
const exercise: WorkoutExercise = {
  id: 'bench', name: '卧推', actualSets: [],
  planned: { id: 'bench', name: '卧推', sets: 3, repsMin: 8, repsMax: 12, weightKg: 40, restSeconds: 90, progression: '' },
}
const blank: Workout = { date: '2026-12-03', title: '上肢训练', status: 'inProgress', exercises: [exercise] }
const working = startSet(blank, exercise, new Date(now - 30_000))
const resting = completeSet(working, 42.5, 11, new Date(now))
const key = (owner: string) => `fitness-coach.workout-overlay.${owner}`
const record = (data: Workout, id = 'workout') => [{ id, data }]
const sessionFor = (data: Workout, owner = ownerA, time = now) => currentWorkoutOverlay(record(data), owner, time)?.session

test('snapshot uses the active record and the actual next-set prescription for a rest', () => {
  const set = { ...working, activeSet: { ...working.activeSet!, weightKg: 42.5, reps: 11 } }
  assert.deepEqual(sessionFor(set), {
    ownerScope: ownerA, workoutId: 'workout', phase: 'set', exerciseName: '卧推', setNumber: 1,
    weightKg: 42.5, reps: 11, targetSets: 3, startedAt: now - 27_000, dueAt: null,
  })
  assert.deepEqual(sessionFor(resting), {
    ownerScope: ownerA, workoutId: 'workout', phase: 'rest', exerciseName: '卧推', setNumber: 2,
    weightKg: 40, reps: null, repsMin: 8, repsMax: 12, targetSets: 3, startedAt: now, dueAt: now + 90_000,
  })

  const second: WorkoutExercise = { id: 'row', name: '划船', targetSets: 2, targetReps: 12, targetWeightKg: 20,
    actualSets: [{ date: '2026-12-03', weightKg: 22.5, reps: 9 }] }
  const outOfOrder = { ...resting, exercises: [second, ...resting.exercises] }
  assert.deepEqual(sessionFor(outOfOrder), {
    ownerScope: ownerA, workoutId: 'workout', phase: 'rest', exerciseName: '划船', setNumber: 2,
    weightKg: 22.5, reps: 9, targetSets: 2, startedAt: now, dueAt: now + 90_000,
  })

  const legacy: Workout = {
    ...blank,
    exercises: [{ id: 'old', name: '旧动作', actualSets: [] }],
    activeSet: { exerciseId: 'old', startedAt: new Date(now).toISOString(), weightKg: 0, reps: 0 },
  }
  assert.equal(sessionFor(legacy)?.weightKg, 0)
  assert.equal(sessionFor(legacy)?.reps, 0)
  assert.equal(sessionFor(legacy)?.targetSets, null)
  const legacyWithoutNumbers = { ...legacy, activeSet: { ...legacy.activeSet!, weightKg: NaN, reps: NaN } }
  assert.equal(sessionFor(legacyWithoutNumbers)?.weightKg, null)
  assert.equal(sessionFor(legacyWithoutNumbers)?.reps, null)
})

test('inactive, elapsed and malformed records cannot keep an old workout displayed', () => {
  assert.equal(sessionFor(blank), undefined)
  assert.equal(sessionFor({ ...working, status: 'complete' }), undefined)
  assert.equal(sessionFor({ ...working, pausedUntil: '2026-12-04' }), undefined)
  assert.equal(sessionFor({ ...working, exercises: [] }), undefined)
  assert.equal(sessionFor({ ...resting, rest: { ...resting.rest!, targetSeconds: 0 } }), undefined)
  assert.equal(sessionFor(working, ownerA, now - 60_000), undefined)
  assert.equal(sessionFor(working, ownerA, now - 27_000 + trainingRecoveryWindow), undefined)
  assert.deepEqual(sessionFor(resting, ownerA, now + 90_000), sessionFor(resting))
  assert.equal(sessionFor(resting, ownerA, now + 90_000 + restRecoveryGrace), undefined)
  assert.equal(currentWorkoutOverlay([...record(resting, 'rested'), ...record(working)], ownerA, now + 91_000)?.session.workoutId, 'workout')
  assert.equal(currentWorkoutOverlay([], ownerA, now), undefined)
})

test('native writes coalesce rapid changes, deduplicate, and clear before replacing the owner', async () => {
  const calls: Array<WorkoutOverlaySession | null> = []
  let release: () => void = () => undefined
  const sync = createWorkoutOverlaySync({
    sync({ session }) {
      calls.push(session)
      return new Promise<void>((resolve) => { release = resolve })
    },
  })
  const a = sessionFor(working)!
  const b = sessionFor(working, ownerB)!
  const running = sync(ownerA, a)
  void sync(ownerA, sessionFor(resting)!)
  void sync(undefined, null)
  void sync(ownerB, b)
  assert.deepEqual(calls, [a])
  release()
  await settled()
  assert.deepEqual(calls, [a, null])
  release()
  await settled()
  assert.deepEqual(calls, [a, null, b])
  release()
  await running
  await sync(ownerB, b)
  assert.deepEqual(calls, [a, null, b])
})

function mockBridge(initial = { supported: true, granted: false }, pending?: WorkoutOverlayOpen) {
  let listener: ((target: WorkoutOverlayOpen) => void) | undefined
  const calls: Array<WorkoutOverlaySession | null> = []
  const mock = {
    calls,
    status: initial,
    permissionCalls: 0,
    getPendingCalls: 0,
    emit: (target: WorkoutOverlayOpen) => listener?.(target),
    bridge: <WorkoutOverlayBridge>{
      async getStatus(): Promise<WorkoutOverlayStatus> { return mock.status },
      async requestPermission(): Promise<WorkoutOverlayStatus> {
        mock.permissionCalls += 1
        return mock.status
      },
      async sync({ session }) { calls.push(session) },
      async addListener(event, callback) {
        assert.equal(event, 'openWorkout')
        listener = callback
        return { remove: async () => { listener = undefined } }
      },
      async getPendingOpen() {
        mock.getPendingCalls += 1
        const target = pending
        pending = undefined
        return target ?? {}
      },
    },
  }
  return mock
}

function setup(platform: WorkoutOverlayPlatform, bridge: WorkoutOverlayBridge, enabled = false) {
  const values = new Map(enabled ? [[key(ownerA), '1']] : [])
  const owner = ref<string | undefined>(ownerA)
  const workouts = ref(record(working))
  const ready = ref(false)
  const opened: string[] = []
  let visibleWorkoutId: string | undefined
  const display = useWorkoutOverlay({
    host: { platform, bridge }, ownerScope: () => owner.value, ready: () => ready.value, workouts: () => workouts.value,
    preference: () => {
      const saved = owner.value ? values.get(key(owner.value)) : undefined
      return saved === undefined ? undefined : saved === '1'
    },
    async savePreference(scope, enabled) {
      values.set(key(scope), enabled ? '1' : '0')
    },
    isWorkoutOpen: (id) => visibleWorkoutId === id,
    openWorkout: (id) => { opened.push(id); visibleWorkoutId = id },
  })
  return { display, owner, workouts, ready, opened, values, leaveWorkout: () => { visibleWorkoutId = undefined } }
}

for (const platform of ['android', 'ios'] as const) {
  test(`${platform} restores only the current account's feature and handles cold and warm native taps`, async (t) => {
    t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
    const tap = { ownerScope: ownerA, workoutId: 'workout' }
    const bridge = mockBridge({ supported: true, granted: true }, tap)
    const { display, owner, workouts, ready, opened, leaveWorkout } = setup(platform, bridge.bridge, true)
    t.after(display.stop)

    await display.start()
    assert.equal(bridge.getPendingCalls, 1)
    assert.deepEqual(bridge.calls, [])
    assert.deepEqual(opened, [])
    ready.value = true
    await settled()
    assert.deepEqual(opened, ['workout'])
    assert.deepEqual(bridge.calls, [sessionFor(working)])
    assert.equal(display.state.enabled, true)
    assert.equal(bridge.permissionCalls, 0)

    bridge.emit(tap)
    await settled()
    assert.deepEqual(opened, ['workout'])
    leaveWorkout()
    bridge.emit({ ...tap, ownerScope: ownerB })
    await settled()
    bridge.emit({ ...tap, workoutId: 'deleted-workout' })
    await settled()
    assert.deepEqual(opened, ['workout'])
    bridge.emit(tap)
    bridge.emit(tap)
    await settled()
    assert.deepEqual(opened, ['workout', 'workout'])
    assert.equal(bridge.calls.length, 1)

    owner.value = ownerB
    await settled()
    assert.equal(display.state.enabled, false)
    assert.equal(bridge.calls.at(-1), null)
    owner.value = ownerA
    workouts.value = record(resting)
    await settled()
    assert.equal(display.state.enabled, true)
    assert.deepEqual(bridge.calls.at(-1), sessionFor(resting))
    assert.equal(bridge.calls.length, 3)

    t.mock.timers.tick(91_000)
    leaveWorkout()
    bridge.emit(tap)
    await settled()
    assert.deepEqual(opened, ['workout', 'workout', 'workout'])
    assert.equal(bridge.calls.length, 3)
    t.mock.timers.tick(restRecoveryGrace)
    await settled()
    assert.equal(bridge.calls.at(-1), null)
    leaveWorkout()
    bridge.emit(tap)
    await settled()
    assert.equal(opened.length, 3)
    assert.equal(bridge.calls.length, 4)
  })
}

test('permission return syncs the preference for the current owner and revocation clears the native session', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const bridge = mockBridge()
  const { display, ready, owner, values } = setup('ios', bridge.bridge)
  t.after(display.stop)
  await display.start()
  ready.value = true
  await settled()
  assert.deepEqual(bridge.calls, [null])
  assert.equal(bridge.permissionCalls, 0)

  await display.toggle()
  assert.equal(bridge.permissionCalls, 1)
  assert.equal(values.get(key(ownerA)), '1')
  assert.equal(display.state.granted, false)
  owner.value = ownerB
  await settled()
  bridge.status = { supported: true, granted: true }
  await display.refresh()
  assert.deepEqual(bridge.calls, [null])
  assert.equal(display.state.enabled, false)

  owner.value = ownerA
  await settled()
  assert.deepEqual(bridge.calls, [null, sessionFor(working)])
  bridge.status = { supported: true, granted: false }
  await display.refresh()
  assert.equal(bridge.calls.at(-1), null)
  assert.equal(display.state.enabled, true)
  await display.toggle()
  assert.equal(values.get(key(ownerA)), '0')
  assert.equal(display.state.enabled, false)
  assert.equal(display.state.hasPreference, true)
  assert.equal(bridge.permissionCalls, 1)
})

test('declining the display is retained across account switches and requires no permission call', async (t) => {
  const bridge = mockBridge()
  const { display, ready, owner, values } = setup('android', bridge.bridge)
  t.after(display.stop)
  await display.start()
  ready.value = true
  await settled()
  assert.equal(display.state.hasPreference, false)
  await display.setEnabled(false)
  assert.equal(display.state.hasPreference, true)
  assert.equal(values.get(key(ownerA)), '0')
  owner.value = ownerB
  await settled()
  assert.equal(display.state.hasPreference, false)
  owner.value = ownerA
  await settled()
  assert.equal(display.state.hasPreference, true)
  assert.equal(display.state.enabled, false)
  assert.equal(bridge.permissionCalls, 0)
})

test('an explicit off and on with permission already granted clears the old snapshot before reopening', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const bridge = mockBridge({ supported: true, granted: true })
  let release: () => void = () => undefined
  const steps: string[] = []
  bridge.bridge.sync = async ({ session }) => {
    steps.push(session?.phase ?? 'clear')
    if (steps.length === 1) await new Promise<void>((resolve) => { release = resolve })
  }
  bridge.bridge.requestPermission = async () => {
    steps.push('request permission')
    return bridge.status
  }
  const { display, ready } = setup('android', bridge.bridge, true)
  t.after(display.stop)
  await display.start()
  ready.value = true
  await settled()
  assert.deepEqual(steps, ['set'])
  await display.toggle()
  await display.toggle()
  assert.deepEqual(steps, ['set', 'request permission'])
  release()
  await settled()
  assert.deepEqual(steps, ['set', 'request permission', 'clear', 'set'])
  await display.refresh()
  assert.equal(steps.length, 4)
})

test('a registered host reporting an unsupported OS never publishes native display state', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const bridge = mockBridge({ supported: false, granted: false })
  const { display, ready } = setup('ios', bridge.bridge, true)
  t.after(display.stop)
  await display.start()
  ready.value = true
  await settled()
  await display.toggle()
  assert.equal(display.state.supported, false)
  assert.deepEqual(bridge.calls, [])
  assert.equal(bridge.permissionCalls, 0)
})

test('a rejected iOS write waits for foreground refresh before retrying the current snapshot', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now })
  const bridge = mockBridge({ supported: true, granted: true })
  let active = false
  bridge.bridge.sync = async ({ session }) => {
    bridge.calls.push(session)
    if (!active) throw new Error('WORKOUT_ACTIVITY_UNAVAILABLE')
  }
  const { display, ready } = setup('ios', bridge.bridge, true)
  t.after(display.stop)
  await display.start()
  ready.value = true
  await settled()
  t.mock.timers.tick(5000)
  await settled()
  assert.deepEqual(bridge.calls, [sessionFor(working)])

  active = true
  await display.refresh()
  await display.refresh()
  assert.deepEqual(bridge.calls, [sessionFor(working), sessionFor(working)])
})
