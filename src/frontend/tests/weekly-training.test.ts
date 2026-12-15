import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { parseExerciseCatalog } from '../src/features/plans/exerciseCatalog'
import type { ActualSet, Exercise, Plan, PlanDay, Workout } from '../src/features/records/types'
import { displayTrainingDayTitle } from '../src/features/training/trainingAreas'
import { calendarLeaves, projectWeekPlan, summarizeTrainingWeek, trainingWeekStart } from '../src/features/training/weekActivity'
import { postponePlan, schedulePosition } from '../src/features/training/workout'

const catalog = parseExerciseCatalog(readFileSync(new URL('../src/features/plans/exercise-catalog.tsv', import.meta.url), 'utf8'))
const monday = '2026-11-30'
const wednesday = '2026-12-02'
const friday = '2026-12-04'
const saturday = '2026-12-05'
const sunday = '2026-12-06'
const bench: Exercise = {
  id: 'bench', name: '杠铃卧推', sets: 3, repsMin: 8, repsMax: 12, weightKg: 40, restSeconds: 90, progression: '',
}

const historyAt = (clock: string) => new Date(`${friday}T${clock}`).toISOString()

function courseHistoryFixture(): Workout {
  const title = '哑铃下肢组合与拉伸（完整版）'
  const outcome = (stepIndex: number, start: string, end: string) => {
    const span = { start: Date.parse(historyAt(start)), end: Date.parse(historyAt(end)) }
    return { stepIndex, date: friday, completedAt: historyAt(end), spans: [span], durationSeconds: (span.end - span.start) / 1000 }
  }
  const action = (stepIndex: number, start: string, end: string): ActualSet => ({
    date: friday, startedAt: historyAt(start), completedAt: historyAt(end), weightKg: null,
    course: { ...outcome(stepIndex, start, end), kind: 'open' },
  })
  const first = action(1, '17:13:05', '17:22:15')
  const last = action(3, '17:33:14', '17:41:30')
  return {
    date: friday, title, planId: 'course', planName: title, status: 'complete',
    startedAt: historyAt('17:10:00'), completedAt: historyAt('17:46:00'),
    course: { sections: [], stepIndex: 4, rests: [outcome(2, '17:22:15', '17:29:35')] },
    exercises: [{ id: 'first', name: '深蹲', actualSets: [first] }, { id: 'last', name: '弓步', actualSets: [last] }],
  }
}

test('课程单场和日总时长按首个动作开始到末个动作结束，分别累加多场', () => {
  const data = courseHistoryFixture()
  const day = summarizeTrainingWeek(friday, [{ id: 'program', data }], [], catalog).days[4]
  assert.equal(day.trainingSeconds, 28 * 60 + 25)
  assert.deepEqual(day.sessions.map(({ start, end, durationSeconds }) => [start, end, durationSeconds]), [[
    Date.parse(historyAt('17:13:05')), Date.parse(historyAt('17:41:30')), 28 * 60 + 25,
  ]])
  assert.equal(day.sessions[0].exercises.reduce((sum, exercise) => sum + (exercise.records[0].timing?.durationSeconds ?? 0), 0), 17 * 60 + 26)
  assert.equal(data.course?.rests[0].durationSeconds, 7 * 60 + 20)

  const second: Workout = { date: friday, title: '自由训练', status: 'complete', exercises: [{ ...bench, actualSets: [{
    date: friday, startedAt: historyAt('20:00:00'), completedAt: historyAt('20:10:00'), weightKg: 40, reps: 8,
  }] }] }
  const both = summarizeTrainingWeek(friday, [{ id: 'program', data }, { id: 'second', data: second }], [], catalog)
  assert.equal(both.todaySeconds, 38 * 60 + 25)
  assert.equal(both.days[4].trainingSeconds, both.todaySeconds)
  assert.deepEqual(both.days[4].sessions.map(({ recordId }) => recordId), ['program', 'second'])
})

test('旧课程的历史可用已存动作时段补齐端点，无法确定首尾时仍可查看组次', () => {
  const data = courseHistoryFixture()
  const first = data.exercises[0].actualSets[0]
  const last = data.exercises[1].actualSets[0]
  assert.ok(first.course && last.course)
  delete first.startedAt
  delete last.completedAt
  last.course.spans = []
  const summarize = () => summarizeTrainingWeek(friday, [{ id: 'old', data }], [], catalog).days[4]
  assert.equal(summarize().trainingSeconds, 28 * 60 + 25)

  first.course.spans = []
  const untimed = summarize()
  assert.equal(untimed.trainingSeconds, undefined)
  assert.equal(untimed.sessions[0].start, undefined)
  assert.deepEqual(untimed.sessions[0].exercises.map(({ name }) => name), ['深蹲', '弓步'])
  assert.deepEqual(untimed.areas, ['腿'])
})

const band = '弹力带拉开'
const row = '杠铃划船'
const stretch = '左侧大腿前侧拉伸'
const backCourse = {
  title: '练背', type: 'train', exercises: [], course: { sections: [
    { id: 'prepare', title: '坐姿划船专项热身', steps: [{ id: 'band', kind: 'open', name: band }] },
    { id: 'back', title: '正式训练', steps: [{ id: 'row', kind: 'open', name: row }] },
    { id: 'finish', title: '整理拉伸', steps: [{ id: 'stretch', kind: 'open', name: stretch }] },
  ] },
} satisfies PlanDay

const localAt = (date: string, clock: string) => new Date(`${date}T${clock}`).toISOString()

function courseSet(stepIndex: number, date: string, start: string, end: string): ActualSet {
  const span = { start: Date.parse(start), end: Date.parse(end) }
  return { date, startedAt: start, completedAt: end, weightKg: null, course: {
    kind: 'open', date, stepIndex, completedAt: end, spans: [span], durationSeconds: (span.end - span.start) / 1000,
  } }
}

test('练背计划与实练只汇总主练部位，同时显示肩部热身和腿部拉伸明细', () => {
  const schedule = [{ ...backCourse, date: friday, cursor: 0 }]
  const at = (time: string) => localAt(friday, time)
  const data: Workout = {
    ...backCourse, date: friday, status: 'complete', planId: 'back', course: { ...backCourse.course, stepIndex: 3, rests: [] },
    exercises: [
      { id: 'band', name: band, actualSets: [courseSet(0, friday, at('19:00:00'), at('19:02:00'))] },
      { id: 'row', name: row, actualSets: [courseSet(1, friday, at('19:03:00'), at('19:10:00'))] },
      { id: 'stretch', name: stretch, actualSets: [courseSet(2, friday, at('19:10:00'), at('19:12:00'))] },
    ],
  }
  const showExercises = ({ name, area }: { name: string; area?: string }) => [name, area]
  const planned = summarizeTrainingWeek(friday, [], schedule, catalog).days[4]
  assert.deepEqual(planned.areas, ['背'])
  assert.deepEqual(planned.schedules[0].areas, ['背'])
  assert.deepEqual(planned.exercises.map(showExercises), [[band, '肩'], [row, '背'], [stretch, '腿']])

  const actual = summarizeTrainingWeek(friday, [{ id: 'back', data }], [], catalog).days[4]
  assert.deepEqual(actual.areas, ['背'])
  assert.deepEqual(actual.sessions[0].exercises.map(showExercises), planned.exercises.map(showExercises))
  assert.equal(actual.trainingSeconds, 12 * 60)
  assert.equal(actual.courseActions, 3)

  const warmupOnly = summarizeTrainingWeek(friday, [{ id: 'back', data: {
    ...data, status: 'inProgress', exercises: [data.exercises[0]],
  } }], schedule, catalog).days[4]
  assert.deepEqual(warmupOnly.areas, [])
  assert.deepEqual(warmupOnly.phases, ['warmup'])
  assert.deepEqual(warmupOnly.schedules[0].areas, ['背'])
  assert.equal(warmupOnly.trainingSeconds, 2 * 60)

  const free = { id: 'free', data: { title: '自由训练', status: 'complete' as const, date: friday, exercises: [{
    id: 'same-name', name: band, actualSets: [{ date: friday, startedAt: at('20:00:00'), completedAt: at('20:03:00'), weightKg: 0, reps: 10 }],
  }] } }
  const both = summarizeTrainingWeek(friday, [{ id: 'back', data }, free], [], catalog).days[4]
  assert.deepEqual(both.areas, ['背', '肩'])
  assert.equal(both.trainingSeconds, 15 * 60)
  assert.deepEqual(both.sessions.map(({ recordId }) => recordId), ['back', 'free'])
})

test('跨午夜的同名课程动作按步骤区分热身和正式组，动作详情和两天的计时均可查', () => {
  const nextMonday = '2026-12-07'
  const course = { sections: [
    { ...backCourse.course.sections[0], title: '动态热身与轻重量推举' },
    { ...backCourse.course.sections[1], steps: [{ id: 'main-band', kind: 'open' as const, name: band }] },
  ] }
  const data: Workout = {
    title: '练肩', date: sunday, status: 'complete', planId: 'overnight', course: { ...course, stepIndex: 2, rests: [] },
    exercises: [{ id: 'band', name: band, actualSets: [
      courseSet(0, nextMonday, localAt(sunday, '23:59:40'), localAt(nextMonday, '00:00:10')),
      courseSet(1, nextMonday, localAt(nextMonday, '00:00:15'), localAt(nextMonday, '00:00:45')),
    ] }],
  }
  const [planned] = summarizeTrainingWeek(nextMonday, [], [
    { title: data.title, date: nextMonday, cursor: 0, type: 'train', exercises: [], course },
  ], catalog).days
  assert.deepEqual(planned.areas, ['肩'])
  assert.equal(planned.exercises.length, 2)

  const records = [{ id: 'overnight', data }]
  const before = summarizeTrainingWeek(nextMonday, records, [], catalog, monday).days[6]
  const after = summarizeTrainingWeek(nextMonday, records, [], catalog).days[0]
  assert.deepEqual(before.phases, ['warmup'])
  assert.deepEqual(before.areas, [])
  assert.equal(before.trainingSeconds, 20)
  assert.equal(before.sets, 0)
  assert.deepEqual(after.areas, ['肩'])
  assert.equal(after.trainingSeconds, 45)
  assert.equal(after.sets, 2)
  assert.equal(after.sessions[0].exercises[0].records.length, 2)
})

test('普通计划按明确用途归类，进阶提示中提到热身仍保留主练部位', () => {
  const exercises = [
    { ...bench, id: 'warm', name: `【热身】${band}` },
    { ...bench, id: 'cool', name: stretch, progression: '阶段：拉伸' },
    { ...bench, id: 'row', name: row, progression: '先热身再做本动作' },
    { ...bench, id: 'unknown', name: '未命名的正式动作' },
  ]
  const title = '自定义方案'
  const schedule = [{ title, date: friday, cursor: 0, type: 'train' as const, exercises }]
  const planned = summarizeTrainingWeek(friday, [], schedule, catalog).days[4]
  assert.deepEqual(planned.areas, ['背'])
  assert.deepEqual(planned.exercises.map(({ area }) => area), ['肩', '腿', '背', undefined])
  const plannedSupport = summarizeTrainingWeek(friday, [], [{
    ...schedule[0], title: '练肩', exercises: exercises.slice(0, 2),
  }], catalog).days[4]
  assert.deepEqual(plannedSupport.areas, [])
  assert.deepEqual(plannedSupport.phases, ['warmup', 'cooldown'])

  const makeActual = (index: number): Workout['exercises'][number] => ({
    id: exercises[index].id, name: index === 0 ? band : exercises[index].name, planned: exercises[index],
    actualSets: [{ date: friday, weightKg: 0, reps: 8 }],
  })
  const log = (indexes: number[]) => summarizeTrainingWeek(friday, [{ id: 'strength', data: {
    title, date: friday, status: 'complete', planId: 'strength', exercises: indexes.map(makeActual),
  } }], [], catalog).days[4]
  const unidentified = log([0, 1, 3])
  assert.deepEqual(unidentified.areas, [])
  assert.deepEqual(unidentified.phases, ['warmup', 'cooldown', 'main'])
  assert.deepEqual(unidentified.sessions[0].exercises.map(({ area }) => area), ['肩', '腿', undefined])
  assert.deepEqual(log([0, 1, 2, 3]).areas, ['背'])
})

test('独立热身和拉伸有明确的日标签，未标记的自由训练按实际动作汇总', () => {
  const name = row
  const exercise = { ...bench, id: 'unmarked', name }
  for (const [title, phase] of [['训练前热身', 'warmup'], ['拉伸跟练', 'cooldown']]) {
    const date = friday
    const planned = summarizeTrainingWeek(date, [], [{ title, date, cursor: 0, type: 'train', exercises: [exercise] }], catalog).days[4]
    assert.deepEqual(planned.phases, [phase])
    assert.deepEqual(planned.areas, [])
    const actual = summarizeTrainingWeek(date, [{ id: 'single', data: {
      title, date, status: 'complete', exercises: [{ id: exercise.id, name, actualSets: [{
        date, weightKg: 0, reps: 10, startedAt: localAt(date, '08:00:00'), completedAt: localAt(date, '08:02:00'),
      }] }],
    } }], [], catalog).days[4]
    assert.deepEqual(actual.phases, [phase])
    assert.deepEqual(actual.areas, [])
    assert.equal(actual.trainingSeconds, 120)
    assert.equal(actual.sessions[0].exercises[0].area, '背')
  }

  const free = summarizeTrainingWeek(friday, [{ id: 'free', data: {
    title: '自由训练', status: 'complete', date: friday, exercises: [{
      id: 'first', name: stretch, actualSets: [{ date: friday, weightKg: 0, reps: 1 }],
    }],
  } }], [], catalog).days[4]
  assert.deepEqual(free.areas, ['腿'])
})

test('课程识别常见的热身和拉伸小节标题，混合主练标题与未标记动作名仍进入主练汇总', () => {
  const titles = [
    ['全身热身', 'warmup'], ['热身激活', 'warmup'], ['热身与激活', 'warmup'], ['胸部热身与激活', 'warmup'],
    ['专项热身', 'warmup'], ['卧推热身', 'warmup'], ['动态热身与轻重量推举', 'warmup'], ['坐姿划船专项热身', 'warmup'],
    ['静态拉伸', 'cooldown'], ['拉伸放松', 'cooldown'], ['训练后拉伸', 'cooldown'], ['整理拉伸', 'cooldown'],
    ['力量训练与拉伸', 'main'], ['热身 · 主练', 'main'], ['热身与正式推举', 'main'], [stretch, 'main'],
  ]
  for (const [title, phase] of titles) {
    const [day] = summarizeTrainingWeek(monday, [], [{
      date: monday, cursor: 0, title: '练腿', type: 'train', exercises: [], course: { sections: [{
        id: 'section', title, steps: [{ id: 'step', kind: 'open', name: stretch }],
      }] },
    }], catalog).days
    assert.deepEqual(day.phases, [phase], title)
    assert.deepEqual(day.areas, phase === 'main' ? ['腿'] : [], title)
  }
})

test('训练部位标题统一短名和连接符，保留带加强或自定义文字的标题', () => {
  const titles = [
    ['肩部加腹', '肩 + 腹'], ['三角肌 ＋ 腹肌训练日', '肩 + 腹'],
    ['胸肌+臂部', '胸 + 手臂'], ['臀部和腿部', '臀 + 腿'], ['背部、核心肌群', '背 + 核心'],
    ['练胸背', '胸 + 背'], ['胸和胸部', '胸'],
    ['肩部加强', '肩部加强'], ['肩部加腹加强', '肩部加腹加强'],
    ['第 2 天 · 肩部加腹', '第 2 天 · 肩部加腹'],
  ]
  for (const [title, label] of titles) assert.equal(displayTrainingDayTitle(title), label)
})

test('周训练识别目录外的明确动作，实际组次与同日计划各自保留部位', () => {
  const title = '肩部加腹'
  const exercises = [
    { ...bench, id: 'raise', name: '哑铃侧平举' },
    { ...bench, id: 'press', name: '坐姿哑铃推肩' },
    { ...bench, id: 'fly', name: '俯身哑铃反向飞鸟' },
    { ...bench, id: 'abs', name: '悬垂举腿' },
    { ...bench, id: 'unknown', name: '肩部加强自用口令' },
  ]
  const schedule = [{ date: monday, cursor: 0, type: 'train' as const, title, exercises }]
  const [planned] = summarizeTrainingWeek(monday, [], schedule, catalog).days
  assert.deepEqual(planned.areas, ['肩', '腹'])
  assert.deepEqual(planned.exercises.map(({ area }) => area), ['肩', '肩', '肩', '腹', undefined])
  assert.equal(planned.title, title)

  const [withOpaqueExercise] = summarizeTrainingWeek(monday, [], [{
    ...schedule[0], exercises: [exercises[0], exercises[4]],
  }], catalog).days
  assert.deepEqual(withOpaqueExercise.areas, ['肩', '腹'])
  assert.equal(withOpaqueExercise.exercises[1].area, undefined)

  const [partial] = summarizeTrainingWeek(monday, [{
    id: 'started', data: {
      date: monday, title, planId: 'plan', status: 'inProgress',
      exercises: exercises.map((exercise, index) => ({
        id: exercise.id, name: exercise.name, planned: exercise,
        actualSets: index === 0 ? [{ date: monday, reps: 8, weightKg: 10 }] : [],
      })),
    },
  }], schedule, catalog).days
  assert.equal(partial.status, 'trained')
  assert.deepEqual(partial.areas, ['肩'])
  assert.deepEqual(partial.schedules[0]?.areas, ['肩', '腹'])
  assert.equal(partial.exercises.length, 1)
  assert.equal(partial.sets, 1)
})

test('实际动作优先使用目录编号或别名，其次使用已保存的计划动作名', () => {
  const set = { date: monday, reps: 8, weightKg: 0 }
  const [day] = summarizeTrainingWeek(monday, [{
    id: 'legacy', data: {
      date: monday, title: '自定义计划', planId: 'plan', status: 'complete',
      exercises: [
        { id: 'with-id', catalogId: '0291', name: '动作个人简称', actualSets: [set] },
        { id: 'by-alias', catalogId: 'deleted-id', name: '侧平板支撑', actualSets: [set] },
        { id: 'by-snapshot', name: '另一个简称', planned: { ...bench, name: '哑铃侧举' }, actualSets: [set] },
        { id: 'unknown', name: '肩部加强自用口令', actualSets: [set] },
      ],
    },
  }], [], catalog).days
  assert.deepEqual(day.areas, ['腹', '核心', '肩'])
  assert.deepEqual(day.exercises.map(({ area }) => area), ['腹', '核心', '肩', undefined])
})

test('本周训练按实际组次日期合并动作，识别补记并保留无时间戳的相同组次', () => {
  const set = { date: wednesday, weightKg: 40, reps: 8 }
  const timed = { ...set, completedAt: '2026-12-01T17:03:00.000Z' }
  const records: { id: string; data: Workout }[] = [{
    id: 'planned',
    data: {
      date: '2026-11-29', title: '上半身', status: 'inProgress', planId: 'plan',
      exercises: [
        { id: bench.id, name: bench.name, planned: bench, actualSets: [timed, { ...set, date: monday }] },
        { id: 'shoulder', name: '哑铃侧平举', actualSets: [{ ...set, date: saturday }, set] },
        { id: 'not-done', name: '腿举', actualSets: [] },
      ],
    },
  }, {
    id: 'manual',
    data: {
      date: friday, title: '补记训练', status: 'complete',
      exercises: [
        { id: 'manual-bench', name: '杠铃　卧推', actualSets: [timed, { ...set, manual: true }, { ...set, manual: true }] },
        { id: 'manual-row', name: '杠铃划船', actualSets: [{ ...set, manual: true }] },
        { id: 'manual-custom', name: '自定义动作', actualSets: [{ ...set, manual: true }] },
      ],
    },
  }]

  const summary = summarizeTrainingWeek(friday, records, [], catalog)
  assert.deepEqual(summary.days.map(({ date, status }) => [date, status]), [
    [monday, 'trained'], ['2026-12-01', 'unrecorded'], [wednesday, 'trained'],
    ['2026-12-03', 'unrecorded'], [friday, 'unrecorded'], [saturday, 'unplanned'], [sunday, 'unplanned'],
  ])
  assert.deepEqual(summary.days[2].areas, ['胸', '肩', '背'])
  assert.deepEqual(summary.days[2].exercises.map(({ name, area, sets }) => [name, area, sets]), [
    [bench.name, '胸', 3], ['哑铃侧平举', '肩', 1], ['杠铃划船', '背', 1], ['自定义动作', undefined, 1],
  ])
  assert.equal(summary.days[0].sets, 1)
  assert.equal(summary.days[2].sets, 6)
  assert.equal(summary.latestId, 'planned')
  assert.deepEqual(summary.progress, {
    completedDays: 0, plannedDays: 0, trainedDays: 2, loggedSets: 7,
  })
})

test('跨日请假只标记点请假的当天，之前的空档仍为无记录，余下训练和休息正常顺延', () => {
  const plan: Plan = {
    name: '跨周训练', scheduledDate: monday, startDate: monday, cursor: 0, active: true,
    days: [
      { title: '胸＋肩训练', type: 'train', exercises: [bench, { ...bench, id: 'custom', name: '自定义计划动作' }] },
      { title: '休息', type: 'rest', exercises: [] },
      { title: '训练日', type: 'train', exercises: [{ ...bench, id: 'custom2', name: '自定义练习' }] },
    ],
  }

  const overdue = schedulePosition('plan', plan, [], friday)
  const effective = projectWeekPlan(plan.days, overdue, friday)
  const week = summarizeTrainingWeek(friday, [], effective, catalog)
  assert.deepEqual(week.days.map(({ status }) => status), [
    'unrecorded', 'unrecorded', 'unrecorded', 'unrecorded', 'planned', 'rest', 'planned',
  ])
  assert.deepEqual(week.days[4].areas, ['胸', '肩'])
  assert.equal(week.days[4].exercises[1].area, undefined)
  assert.deepEqual(week.days[6].areas, [])
  assert.equal(week.days[4].sets, undefined)
  assert.equal(week.latestId, undefined)
  assert.deepEqual(week.progress, {
    completedDays: 0, plannedDays: 2, trainedDays: 0, loggedSets: 0,
  })

  const moved = postponePlan(plan, overdue.cursor, friday)
  const rescheduled = projectWeekPlan(moved.days, schedulePosition('plan', moved, [], friday), friday)
  const leaves = calendarLeaves([{ id: 'plan', data: moved }], [])
  const updated = summarizeTrainingWeek(friday, [], rescheduled, catalog, monday, leaves)
  assert.deepEqual(updated.days.map(({ status }) => status), [
    'unrecorded', 'unrecorded', 'unrecorded', 'unrecorded', 'leave', 'planned', 'rest',
  ])
  assert.deepEqual(updated.days[4].leaves, [{
    date: friday, movedTo: saturday, title: '胸＋肩训练', planName: plan.name, planId: 'plan',
  }])
  assert.equal(updated.progress.trainedDays, 0)
  assert.equal(updated.progress.loggedSets, 0)
  assert.deepEqual(updated.sessionProgress, { completed: 0, planned: 1 })
})

test('休息日有补记时仍展示该日实练，使用训练保存的单部位计划标签', () => {
  const custom = { ...bench, id: 'custom', name: '自定义动作' }
  const actual: Workout = {
    date: saturday, title: '练胸', status: 'complete', planId: 'plan', planCursor: 0,
    exercises: [{ id: custom.id, name: custom.name, planned: custom, actualSets: [{ date: sunday, reps: 10, weightKg: 10, manual: true }] }],
  }
  const week = summarizeTrainingWeek(sunday, [{ id: 'custom-workout', data: actual }], [
    { date: sunday, cursor: 1, type: 'rest', title: '休息', exercises: [] },
  ], catalog)
  assert.equal(week.days[5].status, 'unrecorded')
  assert.equal(week.days[6].status, 'trained')
  assert.deepEqual(week.days[6].areas, ['胸'])
  assert.equal(week.days[6].recordId, 'custom-workout')
  assert.equal(week.days[6].schedules[0]?.type, 'rest')
})

test('翻周时排期按顺延后的第一天定位，跨年后到计划末尾停止', () => {
  const today = '2026-12-27'
  const days: Plan['days'] = Array.from({ length: 11 }, (_, index) => index === 3
    ? { type: 'rest', title: '主动恢复', exercises: [] }
    : { type: 'train', title: `训练 ${index + 1}`, exercises: [bench] })
  const position = { cursor: 2, scheduledDate: '2026-12-26' }

  assert.equal(trainingWeekStart(today), '2026-12-21')
  assert.deepEqual(projectWeekPlan(days, position, today).map(({ date, cursor }) => [date, cursor]), [
    [today, 2],
  ])
  const acrossYear = projectWeekPlan(days, position, today, '2026-12-28')
  assert.deepEqual(acrossYear.map(({ date, cursor }) => [date, cursor]), [
    ['2026-12-28', 3], ['2026-12-29', 4], ['2026-12-30', 5], ['2026-12-31', 6],
    ['2027-01-01', 7], ['2027-01-02', 8], ['2027-01-03', 9],
  ])
  const week = summarizeTrainingWeek(today, [], acrossYear, catalog, '2026-12-28')
  assert.equal(week.days[0].status, 'rest')
  assert.equal(week.days[0].title, '主动恢复')
  assert.equal(week.days[4].status, 'planned')
  assert.deepEqual(projectWeekPlan(days, position, today, '2027-01-04').map(({ date, cursor }) => [date, cursor]), [
    ['2027-01-04', 10],
  ])
  assert.deepEqual(projectWeekPlan(days, position, today, '2027-01-11'), [])
  assert.deepEqual(projectWeekPlan(days, { ...position, scheduledDate: '2027-03-08' }, today), [])
})

test('过去的一周只显示已到日期的实练，记录跨午夜分日且保留最近入口', () => {
  const session: Workout = {
    date: sunday, title: '跨午夜', status: 'complete',
    exercises: [{
      id: bench.id, name: bench.name, actualSets: [
        { date: sunday, weightKg: 40, reps: 8, completedAt: '2026-12-06T15:55:00Z' },
        { date: '2026-12-07', weightKg: 40, reps: 8, completedAt: '2026-12-06T16:05:00Z' },
      ],
    }],
  }
  const records = [{ id: 'overnight', data: session }, {
    id: 'future',
    data: { ...session, exercises: [{ id: bench.id, name: bench.name, actualSets: [{ date: '2026-12-13', weightKg: 40, reps: 8 }] }] },
  }]
  const today = '2026-12-07'
  const oldWeek = summarizeTrainingWeek(today, records, [
    { date: friday, cursor: 0, type: 'train', title: '旧排期', exercises: [bench] },
  ], catalog, monday)
  assert.equal(oldWeek.days[4].status, 'unrecorded')
  assert.equal(oldWeek.days[6].recordId, 'overnight')
  assert.equal(oldWeek.days[6].sets, 1)
  const current = summarizeTrainingWeek(today, records, [], catalog)
  assert.equal(current.days[0].sets, 1)
  assert.equal(current.days[6].status, 'unplanned')
  assert.equal(summarizeTrainingWeek(today, records, [], catalog, '2026-12-14').latestId, 'overnight')
})

test('计划完成按结束的实练日期去重，保留同日待练与自由训练，休息不进入计划分母', () => {
  const thursday = '2026-12-03'
  const makeWorkout = (date: string): Workout => ({
    date, title: '胸部训练', status: 'complete', planId: 'plan',
    exercises: [{ id: bench.id, name: bench.name, actualSets: [{ date, weightKg: 40, reps: 8 }] }],
  })
  const records = [
    { id: 'completed-first', data: makeWorkout(monday) },
    { id: 'completed-second', data: makeWorkout(monday) },
    { id: 'unfinished', data: { ...makeWorkout(wednesday), status: 'inProgress' as const } },
    { id: 'free', data: { ...makeWorkout(thursday), title: '自由训练', planId: undefined } },
    { id: 'empty', data: { ...makeWorkout(thursday), exercises: [] } },
  ]
  const week = summarizeTrainingWeek(thursday, records, [
    { date: thursday, cursor: 2, type: 'train', title: '胸部训练', exercises: [bench] },
    { date: friday, cursor: 3, type: 'rest', title: '休息', exercises: [] },
    { date: saturday, cursor: 4, type: 'train', title: '胸部训练', exercises: [bench] },
  ], catalog)
  assert.deepEqual(week.days[3].sources, ['free'])
  assert.equal(week.days[3].schedules[0]?.exercises[0].sets, 3)
  assert.deepEqual(week.progress, {
    completedDays: 1, plannedDays: 3, trainedDays: 3, loggedSets: 4,
  })

  const sameDate = summarizeTrainingWeek(monday, records, [
    { date: monday, cursor: 2, type: 'train', title: '胸部训练', exercises: [bench] },
  ], catalog)
  assert.equal(sameDate.progress.completedDays, 1)
  assert.equal(sameDate.progress.plannedDays, 1)
  assert.equal(sameDate.days[0].schedules[0]?.type, 'train')
})

test('日计时恢复缺时副本和零秒组，计划跨周只完成一次，当天指标不随周视图切换', () => {
  const nextMonday = '2026-12-07'
  const at = (date: string, clock: string) => new Date(`${date}T${clock}`).toISOString()
  const timed = { date: nextMonday, weightKg: 40, reps: 8, completedAt: at(nextMonday, '00:01:12') }
  const first = { date: sunday, weightKg: 40, reps: 8, startedAt: at(sunday, '23:59:20'), completedAt: at(sunday, '23:59:51') }
  const data: Workout = {
    title: '跨周计划', date: sunday, status: 'complete', planId: 'plan', planCursor: 2,
    exercises: [{ id: bench.id, name: bench.name, actualSets: [
      first,
      timed,
      { ...timed, startedAt: at(nextMonday, '00:00:37') },
      { ...timed, startedAt: at(nextMonday, '00:02:00'), completedAt: at(nextMonday, '00:02:00') },
    ] }],
  }
  const previous = summarizeTrainingWeek(nextMonday, [{ id: 'overnight', data }], [], catalog, monday)
  assert.deepEqual(previous.progress, {
    completedDays: 0, plannedDays: 0, trainedDays: 1, loggedSets: 1,
  })
  assert.equal(previous.days[6].trainingSeconds, 31)
  const current = summarizeTrainingWeek(nextMonday, [{ id: 'overnight', data }], [], catalog)
  assert.deepEqual(current.progress, {
    completedDays: 1, plannedDays: 1, trainedDays: 1, loggedSets: 2,
  })
  assert.equal(current.todaySeconds, 83)
  assert.equal(previous.todaySeconds, current.todaySeconds)
  assert.deepEqual(current.days[0].sessions[0].exercises[0].records.map(({ timing }) => timing?.durationSeconds), [35, 0])
})

test('同日同动作独立场次按实际起点排列，无可靠时间和还没完成首组的记录分别可见', () => {
  const at = (clock: string) => new Date(`${friday}T${clock}`).toISOString()
  const set = { date: friday, weightKg: 40, reps: 8 }
  const finish = (start: string, end: string): Workout => ({
    date: friday, status: 'complete', title: '自由训练', completedAt: at('23:00:00'),
    exercises: [{ id: bench.id, name: bench.name, actualSets: [{ ...set, startedAt: at(start), completedAt: at(end) }] }],
  })
  const active: Workout = {
    date: friday, status: 'inProgress', title: '自由训练', exercises: [{ id: bench.id, name: bench.name, actualSets: [] }],
    activeSet: { exerciseId: bench.id, startedAt: at('22:00:00'), intervalStartedAt: null, weightKg: 40, reps: 8 },
  }
  const manual: Workout = {
    date: friday, status: 'complete', title: '补记训练',
    exercises: [{ id: bench.id, name: bench.name, actualSets: [{ ...set, manual: true }] }],
  }
  const week = summarizeTrainingWeek(friday, [
    { id: 'evening', data: finish('18:10:00', '18:48:00') },
    { id: 'manual', data: manual },
    { id: 'active', data: active },
    { id: 'morning', data: finish('08:10:00', '08:50:00') },
  ], [], catalog)
  assert.equal(week.todaySeconds, 78 * 60)
  assert.deepEqual(week.days[4].sessions.map(({ recordId, start, end, status, exercises }) => [
    recordId, start, end, status, exercises[0]?.name, exercises[0]?.records.length,
  ]), [
    ['morning', Date.parse(at('08:10:00')), Date.parse(at('08:50:00')), 'finished', bench.name, 1],
    ['evening', Date.parse(at('18:10:00')), Date.parse(at('18:48:00')), 'finished', bench.name, 1],
    ['active', Date.parse(at('22:00:00')), undefined, 'active', undefined, undefined],
    ['manual', undefined, undefined, 'untimed', bench.name, 1],
  ])
  assert.equal(summarizeTrainingWeek(friday, [{ id: 'active', data: active }], [], catalog).todaySeconds, 0)
  assert.equal(summarizeTrainingWeek(friday, [{ id: 'manual', data: manual }], [], catalog).todaySeconds, undefined)
})

test('同一个训练记录的补记和缺时组归入当日唯一场次，存在其他场次时保留未计时区', () => {
  const at = (clock: string) => new Date(`${friday}T${clock}`).toISOString()
  const set = { date: friday, weightKg: 40, reps: 8 }
  const first = { ...set, startedAt: at('08:15:00'), completedAt: at('08:16:00'), intervalStartedAt: null }
  const second = { ...set, startedAt: at('18:00:00'), completedAt: at('18:00:20'), intervalStartedAt: null }
  const manual = { ...set, manual: true }
  const missing = { ...set, completedAt: at('08:17:10') }
  const session = (isSplit: boolean) => summarizeTrainingWeek(friday, [{ id: 'workout', data: {
    date: friday, status: 'complete', title: '自由训练', exercises: [
      { id: bench.id, name: bench.name, actualSets: isSplit ? [first, manual, missing, second] : [first, manual, missing] },
    ],
  } }], [], catalog)

  const single = session(false)
  assert.equal(single.todaySeconds, 60)
  assert.equal(single.days[4].sessions.length, 1)
  assert.deepEqual(single.days[4].sessions[0].exercises[0].records.map(({ timing }) => timing?.durationSeconds), [60, undefined, undefined])
  const split = session(true)
  assert.equal(split.todaySeconds, 80)
  assert.deepEqual(split.days[4].sessions.map(({ status, exercises }) => [status, exercises[0].records.length]), [
    ['finished', 1], ['finished', 1], ['untimed', 2],
  ])
})
