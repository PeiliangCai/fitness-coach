import assert from 'node:assert/strict'
import test from 'node:test'
import type { CourseStep, PlanDay, PlanExercise } from '../src/core/types'
import { projectWeekPlan, summarizeTrainingWeek } from '../src/features/training/weekActivity'
import { groupWeekPlanCourse, groupWeekPlanExercises, weekCourseActionName } from '../src/features/training/weekPlanPreview'

function repeatedAction(name: string, weightKg: number, reps: number, rests: readonly (number | undefined)[]): CourseStep[] {
  return rests.flatMap<CourseStep>((seconds, index) => [
    { id: `${name}-${index}`, kind: 'reps', name, reps, weightKg },
    ...(seconds === undefined ? [] : [{ id: `${name}-rest-${index}`, kind: 'rest' as const, seconds }]),
  ])
}

function previewSteps(steps: CourseStep[]) {
  return groupWeekPlanCourse({ sections: [{ id: 'section', title: '预览', steps }] })[0].groups
}

test('跟练相邻组可归并，末组休息时间可不同或省略，原步骤保持原样', () => {
  const sections = [
    { id: 'press', title: '推举', steps: repeatedAction('站姿哑铃推举', 12.5, 12, [120, 120, 120, 120]) },
    { id: 'raise', title: '侧平举', steps: repeatedAction('侧平举', 8, 12, [75, 75, 75, 90]) },
    { id: 'crunch', title: '腹部', steps: repeatedAction('卷腹', 0, 15, [60, 60, undefined]) },
  ]
  const snapshot = structuredClone(sections)
  const preview = groupWeekPlanCourse({ sections })
  assert.deepEqual(preview.map(({ section, groups }) => [section.id, groups.map(({ steps, sets }) => [steps[0].name, sets])]), [
    ['press', [['站姿哑铃推举', 4]]], ['raise', [['侧平举', 4]]], ['crunch', [['卷腹', 3]]],
  ])
  assert.deepEqual(sections, snapshot)
})

test('同一动作多次更改组后休息仍按组数显示，分段标题的动作名和备注可以并入动作行', () => {
  const steps = repeatedAction('侧平举', 8, 12, [60, 60, 90, 60, 60, 120])
  const sections = [
    { id: 'raise', title: '侧平举（单只重量）', steps },
    { id: 'press', title: '侧平举热身', steps: repeatedAction('侧平举', 2, 20, [30]) },
  ]
  const [raise, warmup] = groupWeekPlanCourse({ sections })
  assert.deepEqual(raise.groups.map(({ sets }) => sets), [6])
  assert.equal(raise.actionTitle, '侧平举（单只重量）')
  assert.equal(warmup.actionTitle, undefined)
})

test('分段标题带左右交替备注时仍展示原动作的明确侧别', () => {
  const step = { id: 'raise', kind: 'reps', name: '侧平举', side: 'left', reps: 12 } as const
  assert.equal(weekCourseActionName(step, '侧平举（左右交替）'), '侧平举（左右交替） · 左侧')
  assert.equal(weekCourseActionName({ ...step, side: 'right' }, '侧平举（左右交替）'), '侧平举（左右交替） · 右侧')
  assert.equal(weekCourseActionName(step, '侧平举（左侧）'), '侧平举（左侧）')
  assert.equal(weekCourseActionName(step), '侧平举 · 左侧')
})

test('完整相邻的组合归为一组摘要，组合内部按原顺序展示，零散同名动作各自保留', () => {
  const steps = Array.from({ length: 3 }, (_, index): CourseStep[] => [
    { id: `squat-${index}`, kind: 'reps', name: '高脚杯深蹲', reps: 10 },
    { id: `hold-${index}`, kind: 'duration', name: '深蹲保持', seconds: 10 },
    { id: `rest-${index}`, kind: 'rest', seconds: 45 },
  ]).flat()
  steps.push(
    { id: 'lunge-start', kind: 'reps', name: '弓步', reps: 12 },
    { id: 'bridge', kind: 'open', name: '臀桥' },
    { id: 'lunge-end', kind: 'reps', name: '弓步', reps: 12 },
  )
  assert.deepEqual(previewSteps(steps).map(({ steps, sets }) => [steps.map(({ id }) => id), sets]), [
    [['squat-0', 'hold-0'], 3], [['lunge-start'], 1], [['bridge'], 1], [['lunge-end'], 1],
  ])
})

test('跟练分组区分目标类型、重量、次数、时长、目录动作和左右侧', () => {
  const common = { name: '侧平举', weightKg: 8, side: 'left', catalogId: 'raise' } as const
  const first = { ...common, id: 'first', kind: 'reps', reps: 12 } as const
  const variants: CourseStep[] = [
    { ...first, id: 'weight', weightKg: 10 },
    { ...first, id: 'reps', reps: 10 },
    { ...first, id: 'side', side: 'right' },
    { ...first, id: 'catalog', catalogId: 'different-raise' },
    { ...common, id: 'duration', kind: 'duration', seconds: 12 },
    { ...common, id: 'open', kind: 'open' },
  ]
  for (const variant of variants) {
    assert.deepEqual(previewSteps([first, variant]).map(({ sets }) => sets), [1, 1], variant.id)
  }
  const timed = { ...common, id: 'timed', kind: 'duration', seconds: 12 } as const
  assert.deepEqual(previewSteps([timed, { ...timed, id: 'longer', seconds: 16 }]).map(({ sets }) => sets), [1, 1])
})

test('热身和左右侧交替处方保留，连续两轮的左右组合只标一次组数', () => {
  const base = { name: '哑铃划船', kind: 'reps' } as const
  const steps: CourseStep[] = [
    { ...base, id: 'warmup', weightKg: 4, reps: 20 },
    { ...base, id: 'left-1', weightKg: 12, reps: 10, side: 'left' },
    { ...base, id: 'right-1', weightKg: 12, reps: 10, side: 'right' },
    { ...base, id: 'left-2', weightKg: 12, reps: 10, side: 'left' },
    { ...base, id: 'right-2', weightKg: 12, reps: 10, side: 'right' },
  ]
  assert.deepEqual(previewSteps(steps).map(({ steps, sets }) => [steps.map(({ id, side }) => [id, side]), sets]), [
    [[['warmup', undefined]], 1], [[['left-1', 'left'], ['right-1', 'right']], 2],
  ])
})

test('普通力量只合并目标相同的相邻动作，累加已有组数', () => {
  const exercise: PlanExercise = {
    id: 'bench', name: '杠铃卧推', sets: 2, repsMin: 8, repsMax: 12, weightKg: 40, restSeconds: 90, progression: '',
  }
  const groups = groupWeekPlanExercises([
    exercise, { ...exercise, id: 'repeat', sets: 3 }, { ...exercise, id: 'row', name: '杠铃划船' }, { ...exercise, id: 'bench-end' },
  ])
  assert.deepEqual(groups.map(({ exercise, sets }) => [exercise.id, sets]), [['bench', 5], ['row', 2], ['bench-end', 2]])
  assert.equal(exercise.sets, 2)

  for (const difference of [{ weightKg: 45 }, { repsMin: 6 }, { repsMax: 10 }, { restSeconds: 120 }, { progression: '下次加重' }]) {
    assert.deepEqual(groupWeekPlanExercises([exercise, { ...exercise, ...difference, id: 'different' }]).map(({ sets }) => sets), [2, 2])
  }
})

test('周仪表盘保留同日各份计划与课程各训练段的边界', () => {
  const day: PlanDay = {
    type: 'train', title: '腿部', exercises: [], course: { sections: [
      { id: 'warmup', title: '热身', steps: [{ id: 'warmup-squat', kind: 'reps', name: '深蹲', reps: 10 }] },
      { id: 'main', title: '主训练', steps: [{ id: 'main-squat', kind: 'reps', name: '深蹲', reps: 10 }] },
    ] },
  }
  const today = '2026-12-07'
  const schedules = ['甲计划', '乙计划'].flatMap((name) => projectWeekPlan(
    { name, days: [day] }, { cursor: 0, scheduledDate: today }, today, today, name,
  ))
  const [monday] = summarizeTrainingWeek(today, [], schedules, [], today).days
  assert.deepEqual(monday.schedules.map(({ planName }) => planName), ['甲计划', '乙计划'])
  for (const schedule of monday.schedules) {
    assert.ok(schedule.day.course)
    assert.deepEqual(groupWeekPlanCourse(schedule.day.course).map(({ section, groups }) => [section.id, groups.map(({ sets }) => sets)]), [
      ['warmup', [1]], ['main', [1]],
    ])
  }
})
