import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { createRenderer, nextTick, shallowRef } from 'vue'
import { createClient, newId } from '../src/core/client'
import { notifications } from '../src/core/notifications'
import type { PlanDay, Session } from '../src/core/types'
import { courseStepName } from '../src/features/plans/coursePlan'
import { localDate, moveDate } from '../src/features/records/localDate'
import type { Plan, Workout } from '../src/features/records/types'
import { completeCourseStep, continueCourseAtDeadline, currentCourseStep, pauseCourseStep, startCourseStep } from '../src/features/training/courseWorkout'
import { useCourseTraining } from '../src/features/training/useCourseTraining'
import { summarizeTrainingWeek } from '../src/features/training/weekActivity'
import { currentTraining, performedSets, plannedWorkout, restReminder, schedulePosition, workoutCompletionChanges } from '../src/features/training/workout'
import { currentWorkoutOverlay } from '../src/features/training/workoutOverlay'
import { AccountStore } from '../src/storage/account-store'

const at = (seconds: number) => Date.parse('2026-12-01T17:00:00') + seconds * 1000
const date = localDate(new Date(at(0)))
const course: PlanDay = {
  title: '髋部跟练', type: 'train', exercises: [],
  course: { sections: [
    {
      id: 'setup', title: '准备',
      steps: [{ id: 'leading-rest', kind: 'rest', seconds: 3 }],
    },
    {
      id: 'main', title: '左右两侧',
      steps: [
        { id: 'left-reps', kind: 'reps', name: '髋部抬升', side: 'left', reps: 10 },
        { id: 'left-hold', kind: 'duration', name: '髋部保持', side: 'left', seconds: 10 },
        { id: 'transition', kind: 'rest', seconds: 45 },
        { id: 'right-reps', kind: 'reps', name: '髋部抬升', side: 'right', reps: 10, weightKg: 4 },
        { id: 'right-hold', kind: 'duration', name: '髋部保持', side: 'right', seconds: 10 },
        { id: 'reset', kind: 'duration', name: '呼吸', seconds: 2 },
        { id: 'free-time', kind: 'open', name: '放松' },
        { id: 'trailing-rest', kind: 'rest', seconds: 5 },
      ],
    },
  ] },
}
const plan: Plan = { name: '活动度', active: true, startDate: date, scheduledDate: date, cursor: 0, days: [course, course] }
const planId = 'plan'
const id = 'plan-0'

const begin = () => plannedWorkout(planId, 0, date, course, new Date(at(0)), { planName: plan.name })

function mountCourse(t: TestContext, data = begin()) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: at(0) })
  t.mock.method(notifications, 'prepareForTraining', () => undefined)
  t.mock.method(notifications, 'acknowledgeTrainingAlert', () => undefined)
  const document = Object.assign(new EventTarget(), { visibilityState: 'visible' })
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: document })
  const record = shallowRef({ id, data })
  const saves: boolean[] = []
  let training!: ReturnType<typeof useCourseTraining>
  const { createApp } = createRenderer<object, object>({
    createElement: () => ({}), createText: () => ({}), createComment: () => ({}),
    parentNode: () => null, nextSibling: () => null,
    insert() {}, remove() {}, patchProp() {}, setText() {}, setElementText() {},
  })
  const app = createApp({
    setup() {
      training = useCourseTraining({
        selected: () => record.value, visible: () => true,
        async save(workoutId, updated, expected, cancelPrevious) {
          assert.equal(workoutId, record.value.id)
          assert.equal(expected, record.value.data)
          saves.push(cancelPrevious)
          record.value = { id: workoutId, data: updated }
        },
      })
      return () => null
    },
  })
  app.mount({})
  t.after(() => {
    app.unmount()
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument)
    else Reflect.deleteProperty(globalThis, 'document')
  })
  const setVisible = (visible: boolean) => {
    document.visibilityState = visible ? 'visible' : 'hidden'
    document.dispatchEvent(new Event('visibilitychange'))
  }
  const advance = async (ms: number) => {
    t.mock.timers.tick(ms)
    await nextTick()
  }
  return { record, saves, setVisible, advance, command: training.command }
}

test('动作名已有侧别时仅省略界面标签，保存时保留名称和侧别', () => {
  const step = { id: 'left', kind: 'duration' as const, name: '俯身左腿保持', side: 'left' as const, seconds: 10 }
  assert.equal(courseStepName(step), '俯身左腿保持')
  assert.equal(courseStepName({ ...step, side: 'right' }), '俯身左腿保持 · 右侧')
  assert.equal(courseStepName({ ...step, name: '腿部保持' }), '腿部保持 · 左侧')
  const day: PlanDay = { ...course, course: { sections: [{ id: 'hold', title: '动作', steps: [step] }] } }
  const data = plannedWorkout(planId, 0, date, day, new Date(at(0)))
  assert.equal(completeCourseStep(data, 0, at(12.999), true), data)
  const done = completeCourseStep(data, 0, at(13), true)
  assert.deepEqual(done.course?.sections[0].steps[0], step)
  assert.equal(done.exercises[0].name, step.name)
  assert.equal(done.exercises[0].actualSets[0].course?.side, 'left')
})

test('分段跟练依次记录左右、保持、开放计时与首尾休息，连续定时不插默认休息', () => {
  const initial = begin()
  assert.equal(currentCourseStep(initial, at(0))?.step.id, 'leading-rest')
  assert.equal(performedSets(initial), 0)
  assert.deepEqual(restReminder(id, initial), { workoutId: id, dueAt: new Date(at(3)).toISOString(), course: { kind: 'rest' } })
  assert.equal(completeCourseStep(initial, 0, at(2.999), true), initial)

  const left = completeCourseStep(initial, 0, at(3), true)
  assert.equal(left.course?.rests[0].durationSeconds, 3)
  assert.equal(currentCourseStep(left, at(3))?.step.id, 'left-reps')
  assert.equal(currentCourseStep(left, at(3))?.timer?.runningSince, at(6))
  assert.equal(completeCourseStep(left, 1, at(5.999), true, 9), left)
  assert.equal(completeCourseStep(left, 1, at(7), true, 0), left)
  const leftHold = completeCourseStep(left, 1, at(7), true, 9)
  assert.equal(leftHold.exercises[0].actualSets[0].reps, 9)
  assert.equal(leftHold.exercises[0].actualSets[0].weightKg, null)
  assert.equal(leftHold.exercises[0].actualSets[0].course?.side, 'left')
  assert.equal(completeCourseStep(leftHold, 1, at(7), true, 9), leftHold)
  assert.equal(currentCourseStep(leftHold, at(7.2))?.remainingSeconds, 10)
  assert.equal(currentCourseStep(leftHold, at(7.2))?.dueAt, at(20))
  assert.deepEqual(restReminder(id, leftHold)?.course, { kind: 'duration', name: '髋部保持 · 左侧' })

  const rest = completeCourseStep(leftHold, 2, at(20), true)
  assert.equal(rest.exercises[1].actualSets[0].reps, undefined)
  assert.equal(rest.exercises[1].actualSets[0].course?.durationSeconds, 10)
  assert.equal(currentCourseStep(rest, at(20))?.remainingSeconds, 45)
  assert.equal(currentTraining([{ id, data: rest }], at(21))?.activity, 'rest')
  const restful = currentWorkoutOverlay([{ id, data: rest }], 'test', at(21))?.session
  assert.equal(restful?.phase, 'rest')
  assert.equal(restful?.dueAt, at(65))
  assert.equal(restful?.exerciseName, '髋部抬升 · 右侧')

  const right = completeCourseStep(rest, 3, at(65), true)
  const rightHold = completeCourseStep(right, 4, at(69), true, 10)
  assert.equal(currentWorkoutOverlay([{ id, data: rightHold }], 'test', at(71)), undefined)
  const actionOverlay = currentWorkoutOverlay([{ id, data: rightHold }], 'test', at(73))?.session
  assert.equal(actionOverlay?.phase, 'set')
  assert.equal(actionOverlay?.exerciseName, '髋部保持 · 右侧 · 10 秒')
  assert.equal(actionOverlay?.dueAt, null)
  assert.equal(rightHold.exercises[2].actualSets[0].weightKg, 4)

  const reset = completeCourseStep(rightHold, 5, at(82), true)
  assert.equal(currentCourseStep(reset, at(82))?.remainingSeconds, 2)
  const open = completeCourseStep(reset, 6, at(87), true)
  assert.equal(currentCourseStep(open, at(93.9))?.elapsedSeconds, 3)
  assert.equal(restReminder(id, open), null)
  const coolDown = completeCourseStep(open, 7, at(95), true)
  assert.equal(coolDown.status, 'inProgress')
  assert.equal(coolDown.exercises[5].actualSets[0].course?.durationSeconds, 5)
  const finished = completeCourseStep(coolDown, 8, at(100), true)
  assert.equal(finished.status, 'complete')
  assert.equal(performedSets(finished), 6)
  assert.deepEqual(finished.course?.rests.map(({ durationSeconds }) => durationSeconds), [3, 45, 5])
  assert.equal(finished.activeSet, undefined)
  assert.equal(finished.rest, undefined)
  assert.equal(restReminder(id, finished), null)

  const week = summarizeTrainingWeek(date, [{ id, data: finished }], [], [])
  assert.equal(week.todaySeconds, 89)
  assert.equal(week.progress.trainedDays, 1)
  assert.equal(week.progress.loggedSets, 6)
  assert.deepEqual(week.sessionProgress, { completed: 1, planned: 1 })
  const day = week.days.find((day) => day.date === date)
  assert.equal(day?.sessions.length, 1)
  assert.deepEqual(day?.sessions.map(({ start, end, durationSeconds }) => [start, end, durationSeconds]), [[at(6), at(95), 89]])
})

test('前台休息到点进入计次动作准备，取消后保留休息记录且可以重新准备', async (t) => {
  const { record, saves, command, advance } = mountCourse(t)
  await advance(3_000)
  assert.equal(currentCourseStep(record.value.data, Date.now())?.timer?.runningSince, at(6))
  await command('complete', 1, 10)
  assert.equal(performedSets(record.value.data), 0)
  assert.deepEqual(saves, [false])

  await advance(1_000)
  await command('cancelPreparation', 1)
  await advance(5_000)
  assert.equal(currentCourseStep(record.value.data, Date.now())?.step.id, 'left-reps')
  assert.equal(currentCourseStep(record.value.data, Date.now())?.timer, undefined)
  assert.equal(performedSets(record.value.data), 0)
  assert.deepEqual(record.value.data.course?.rests[0].spans, [{ start: at(0), end: at(3) }])

  await command('start', 1)
  assert.equal(currentCourseStep(record.value.data, Date.now())?.timer?.runningSince, at(12))
  await advance(3_000)
  await command('cancelPreparation', 1)
  assert.equal(currentCourseStep(record.value.data, Date.now())?.timer?.runningSince, at(12))
  await advance(1_000)
  await command('complete', 1, 9)
  assert.equal(record.value.data.exercises[0].actualSets[0].reps, 9)
  assert.deepEqual(record.value.data.exercises[0].actualSets[0].course?.spans, [{ start: at(12), end: at(13) }])
})

test('提前结束休息按实记录并开始定时动作准备，重复点击和取消都不会跳步', async (t) => {
  const steps = course.course!.sections.flatMap(({ steps }) => steps).filter(({ id }) => id !== 'left-reps')
  const workout = plannedWorkout(planId, 0, date, {
    ...course, course: { sections: [{ id: 'early', title: '动作', steps }] },
  }, new Date(at(0)))
  const { record, saves, command, advance } = mountCourse(t, workout)
  await advance(2_000)
  await Promise.all([command('complete', 0), command('complete', 0)])
  assert.deepEqual(saves, [true])
  assert.deepEqual(record.value.data.course?.rests[0].spans, [{ start: at(0), end: at(2) }])
  assert.equal(record.value.data.course?.rests[0].durationSeconds, 2)
  assert.equal(currentCourseStep(record.value.data, Date.now())?.timer?.runningSince, at(5))
  assert.equal(restReminder(id, record.value.data)?.dueAt, new Date(at(15)).toISOString())

  await advance(1_000)
  await command('cancelPreparation', 1)
  assert.deepEqual(saves, [true, true])
  assert.equal(restReminder(id, record.value.data), null)
  await advance(17_000)
  assert.equal(currentCourseStep(record.value.data, Date.now())?.step.id, 'left-hold')
  assert.equal(currentCourseStep(record.value.data, Date.now())?.timer, undefined)
  assert.equal(performedSets(record.value.data), 0)

  await command('start', 1)
  assert.equal(currentCourseStep(record.value.data, Date.now())?.timer?.runningSince, at(23))
  await advance(8_000)
  await command('complete', 1)
  assert.equal(record.value.data.exercises[0].actualSets[0].course?.durationSeconds, 5)
  assert.equal(currentCourseStep(record.value.data, Date.now())?.step.kind, 'rest')
  assert.equal(restReminder(id, record.value.data)?.dueAt, new Date(at(73)).toISOString())
})

test('后台休息到点只结算休息，回前台时下一动作仍待开始', async (t) => {
  const { record, command, setVisible, advance } = mountCourse(t)
  await advance(2_000)
  setVisible(false)
  await nextTick()
  await advance(2_000)
  assert.equal(record.value.data.course?.stepIndex, 0)
  setVisible(true)
  await nextTick()
  await advance(0)
  assert.equal(record.value.data.course?.rests[0].durationSeconds, 3)
  assert.equal(currentCourseStep(record.value.data, Date.now())?.step.id, 'left-reps')
  assert.equal(currentCourseStep(record.value.data, Date.now())?.timer, undefined)
  await command('start', 1)
  assert.equal(currentCourseStep(record.value.data, Date.now())?.timer?.runningSince, at(7))
})

test('提前结束会依次衔接相邻休息，最后一个休息结束时直接结课', async (t) => {
  const workout = plannedWorkout(planId, 0, date, {
    ...course, course: { sections: [{ id: 'rests', title: '动作', steps: [
      { id: 'first-rest', kind: 'rest', seconds: 3 },
      { id: 'second-rest', kind: 'rest', seconds: 4 },
      { id: 'hold', kind: 'duration', name: '保持', seconds: 2 },
      { id: 'last-rest', kind: 'rest', seconds: 3 },
    ] }] },
  }, new Date(at(0)))
  const { record, command, advance } = mountCourse(t, workout)
  await advance(1_000)
  await command('complete', 0)
  assert.equal(currentCourseStep(record.value.data, Date.now())?.step.id, 'second-rest')
  assert.equal(currentCourseStep(record.value.data, Date.now())?.timer?.runningSince, at(1))
  await advance(4_000)
  assert.equal(currentCourseStep(record.value.data, Date.now())?.timer?.runningSince, at(8))
  await advance(5_000)
  assert.equal(currentCourseStep(record.value.data, Date.now())?.step.id, 'last-rest')
  await advance(1_000)
  await command('complete', 3)
  assert.equal(record.value.data.status, 'complete')
  assert.equal(performedSets(record.value.data), 1)
  assert.deepEqual(record.value.data.course?.rests.map(({ durationSeconds }) => durationSeconds), [1, 4, 1])
})

test('课程动作时钟排除暂停，历史依首尾记录本场时长，离开很久只结算一个定时步骤', () => {
  const left = completeCourseStep(begin(), 0, at(3), true)
  const working = completeCourseStep(left, 1, at(7), true, 10)
  const cancel = pauseCourseStep(working, 2, at(8))
  assert.equal(currentCourseStep(cancel, at(10))?.timer, undefined)
  assert.equal(restReminder(id, cancel), null)
  const paused = pauseCourseStep(working, 2, at(14))
  assert.equal(restReminder(id, paused), null)
  assert.equal(currentCourseStep(paused, at(800))?.remainingSeconds, 6)
  const resumed = startCourseStep(paused, 2, at(1000))
  assert.equal(currentCourseStep(resumed, at(1001))?.remainingSeconds, 6)
  assert.deepEqual(pauseCourseStep(resumed, 2, at(1001)), paused)
  assert.equal(currentCourseStep(resumed, at(1007))?.remainingSeconds, 2)
  assert.equal(continueCourseAtDeadline(at(1009), at(1009.4), at(995)), true)
  assert.equal(continueCourseAtDeadline(at(1009), at(1009.4), at(1009.1)), false)
  assert.equal(continueCourseAtDeadline(at(1009), at(3500), at(1000)), false)
  const restored = JSON.parse(JSON.stringify(resumed)) as Workout
  const waiting = completeCourseStep(restored, 2, at(3500), continueCourseAtDeadline(at(1009), at(3500), at(3500)))
  assert.equal(performedSets(waiting), 2)
  assert.equal(waiting.course?.rests.length, 1)
  assert.equal(currentCourseStep(waiting, at(3500))?.step.id, 'transition')
  assert.equal(currentCourseStep(waiting, at(3500))?.timer, undefined)
  assert.equal(waiting.exercises[1].actualSets[0].course?.durationSeconds, 10)
  assert.deepEqual(waiting.exercises[1].actualSets[0].course?.spans, [
    { start: at(10), end: at(14) }, { start: at(1003), end: at(1009) },
  ])
  const week = summarizeTrainingWeek(date, [{ id, data: waiting }], [], [])
  const session = week.days.find((day) => day.date === date)?.sessions[0]
  assert.equal(week.todaySeconds, 14)
  assert.deepEqual([session?.start, session?.end, session?.durationSeconds], [at(6), at(1009), 14])
})

test('纯休息不会计入实练或课程完成，尾部跨日休息归入休息记录', () => {
  const noActions = {
    ...course, course: { sections: [{ id: 'only', title: '休息', steps: [{ id: 'rest', kind: 'rest' as const, seconds: 3 }] }] },
  }
  assert.equal(plannedWorkout(planId, 0, date, noActions, new Date(at(0))).course, undefined)
  const resting = completeCourseStep(begin(), 0, at(3), false)
  assert.equal(summarizeTrainingWeek(date, [{ id, data: resting }], [], []).progress.trainedDays, 0)
  assert.equal(summarizeTrainingWeek(date, [{ id, data: resting }], [], []).todaySeconds, 0)

  const tomorrow = moveDate(date, 1)
  const beforeMidnight = Date.parse(`${date}T23:59:54`)
  const short: PlanDay = { ...course, course: { sections: [{ id: 'night', title: '晚练', steps: [
    { id: 'stretch', kind: 'duration', name: '伸展', seconds: 2 },
    { id: 'rest', kind: 'rest', seconds: 8 },
  ] }] } }
  const starting = plannedWorkout(planId, 0, date, short, new Date(beforeMidnight))
  const restingAtNight = completeCourseStep(starting, 0, beforeMidnight + 5_000, true)
  const finished = completeCourseStep(restingAtNight, 1, beforeMidnight + 13_000, true)
  const week = summarizeTrainingWeek(tomorrow, [{ id, data: finished }], [], [])
  assert.equal(week.progress.trainedDays, 1)
  assert.equal(week.days.find((day) => day.date === date)?.trainingSeconds, 2)
  assert.equal(week.days.find((day) => day.date === tomorrow)?.sessions.length, 0)
  assert.equal(week.todaySeconds, 0)
})

test('课程场次跨过午夜时，场内休息按本地日期计入每日时长', () => {
  const tomorrow = moveDate(date, 1)
  const beforeMidnight = Date.parse(`${date}T23:59:50`)
  const overnight: PlanDay = { ...course, course: { sections: [{ id: 'night', title: '晚练', steps: [
    { id: 'first', kind: 'duration', name: '伸展', seconds: 2 },
    { id: 'rest', kind: 'rest', seconds: 8 },
    { id: 'last', kind: 'duration', name: '放松', seconds: 2 },
  ] }] } }
  let recorded = plannedWorkout(planId, 0, date, overnight, new Date(beforeMidnight))
  for (const [index, end] of [[0, 5], [1, 13], [2, 18]]) recorded = completeCourseStep(recorded, index, beforeMidnight + end * 1000, true)

  const week = summarizeTrainingWeek(tomorrow, [{ id, data: recorded }], [], [])
  const firstDay = week.days.find((day) => day.date === date)
  const lastDay = week.days.find((day) => day.date === tomorrow)
  assert.equal(firstDay?.trainingSeconds, 7)
  assert.equal(lastDay?.trainingSeconds, 8)
  assert.equal(lastDay?.sessions[0].key, firstDay?.sessions[0].key)
  assert.equal(lastDay?.sessions[0].start, beforeMidnight + 3_000)
  assert.equal(lastDay?.sessions[0].end, beforeMidnight + 18_000)

  let withPause = plannedWorkout(planId, 0, date, overnight, new Date(beforeMidnight))
  withPause = completeCourseStep(withPause, 0, beforeMidnight + 5_000, true)
  withPause = pauseCourseStep(withPause, 1, beforeMidnight + 7_000)
  withPause = startCourseStep(withPause, 1, beforeMidnight + 20_000)
  withPause = completeCourseStep(withPause, 1, beforeMidnight + 26_000, true)
  withPause = completeCourseStep(withPause, 2, beforeMidnight + 31_000, true)

  const pausedWeek = summarizeTrainingWeek(tomorrow, [{ id, data: withPause }], [], [])
  const pausedFirstDay = pausedWeek.days.find((day) => day.date === date)
  const pausedLastDay = pausedWeek.days.find((day) => day.date === tomorrow)
  assert.equal(withPause.course?.rests[0].durationSeconds, 8)
  assert.equal(pausedFirstDay?.trainingSeconds, 4)
  assert.equal(pausedLastDay?.trainingSeconds, 11)
  assert.equal(pausedLastDay?.sessions[0].durationSeconds, 15)
})

test('离线换窗口会恢复暂停的步骤，陈旧写入无法重复结课或推进计划', async (t) => {
  const session: Session = { userId: 'course-fixture', token: 'course-fixture-token', phone: '+8619800000002' }
  const database = newId()
  const store = new AccountStore(database)
  const first = createClient({ store, online: () => false, background: false })
  const second = createClient({ store: new AccountStore(database), online: () => false, background: false })
  t.after(async () => { await Promise.all([first.dispose(), second.dispose()]) })
  await store.setSession(undefined, session)
  await first.initialize()
  await first.save('plan', planId, plan)
  await first.prepareWorkout(id, { date, initial: begin() })
  const opened = first.get<Workout>('workout', id)!
  const paused = pauseCourseStep(opened.data, 0, at(1))
  await first.saveMany([{ kind: 'workout', id, data: paused, expected: opened.data }])
  await second.initialize()
  const fromDisk = second.get<Workout>('workout', id)!
  assert.equal(currentCourseStep(fromDisk.data, at(18))?.remainingSeconds, 2)
  assert.equal(currentCourseStep(fromDisk.data, at(18))?.timer?.runningSince, undefined)

  let final = startCourseStep(fromDisk.data, 0, at(30))
  for (const [index, seconds, reps] of [[0, 32], [1, 36, 10], [2, 49], [3, 94], [4, 98, 10], [5, 111], [6, 116], [7, 120], [8, 125]]) {
    final = completeCourseStep(final, index, at(seconds), true, reps)
  }
  assert.equal(final.status, 'complete')
  const planRecord = first.get<Plan>('plan', planId)!
  const changes = workoutCompletionChanges(fromDisk, final, planRecord, [fromDisk], date)
  await first.saveMany(changes)
  await assert.rejects(second.saveMany(changes), /训练记录已在其他窗口更新/)
  assert.equal(second.list<Workout>('workout').length, 1)
  const savedPlan = second.get<Plan>('plan', planId)!
  assert.equal(savedPlan.data.cursor, 1)
  assert.equal(savedPlan.data.scheduledDate, moveDate(date, 1))
  assert.equal(schedulePosition(planId, savedPlan.data, second.list<Workout>('workout'), date).cursor, 1)
})
