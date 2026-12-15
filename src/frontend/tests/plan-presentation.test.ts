import assert from 'node:assert/strict'
import test from 'node:test'
import type { CoursePlan, CourseSection, CourseStep } from '../src/core/types'
import { coursePreviewStats, isLongPlanDay, isLongPlanPreview, planDayDetails, planPreviewProgress, retainedDayIndex } from '../src/features/plans/planPresentation'
import type { Exercise, Plan, PlanDay } from '../src/features/records/types'

const action: CourseStep = { id: 'press', kind: 'reps', name: '推举', reps: 8, weightKg: 12.5 }
const pause: CourseStep = { id: 'pause', kind: 'rest', seconds: 90 }
const shortCourse: CoursePlan = { sections: [{ id: 'warm-up', title: '热身', steps: [action, pause] }] }
const longSection: CourseSection = {
  id: 'strength', title: '力量训练', steps: Array.from({ length: 13 }, (_, index) => ({
    ...(index % 2 ? pause : action), id: `step-${index}`,
  })),
}
const restDay: PlanDay = { title: '恢复', type: 'rest', exercises: [] }
const courseDay: PlanDay = { title: '肩部', type: 'train', exercises: [], course: shortCourse }
const plan: Plan = {
  name: '循环计划', days: [courseDay, courseDay, courseDay, restDay, courseDay], repeatCount: 6,
  startDate: '2026-12-12', scheduledDate: '2026-12-12', cursor: 1, active: true,
}

test('计划预览定位到当前循环的日序和轮次，暂停或完成后从第一天浏览', () => {
  assert.deepEqual(planPreviewProgress(plan, 1), { currentDayIndex: 1, currentRound: 1 })
  assert.deepEqual(planPreviewProgress(plan, 5), { currentDayIndex: 0, currentRound: 2 })
  assert.deepEqual(planPreviewProgress(plan, 28), { currentDayIndex: 3, currentRound: 6 })
  assert.equal(planPreviewProgress(plan, 30), undefined)
  assert.equal(planPreviewProgress({ ...plan, active: false }, 1), undefined)
})

test('训练复盘保留的当天可以先预览，新循环从下一天开始计数', () => {
  const revised = { ...plan, cycleStartCursor: 8, retainedDay: courseDay }
  assert.deepEqual(planPreviewProgress(revised, 7), { currentDayIndex: retainedDayIndex, retainedDay: courseDay })
  assert.deepEqual(planPreviewProgress(revised, 8), { currentDayIndex: 0, currentRound: 1 })
  assert.deepEqual(planPreviewProgress(revised, 14), { currentDayIndex: 1, currentRound: 2 })
  assert.equal(planPreviewProgress(revised, 6), undefined)
})

test('短课程直接展示，单段长课程和多分段课程支持按段折叠，步数包含休息', () => {
  assert.deepEqual(coursePreviewStats(shortCourse), { sections: 1, steps: 2, collapsible: false })
  assert.deepEqual(coursePreviewStats({ sections: [longSection] }), { sections: 1, steps: 13, collapsible: true })
  const longCourse = { sections: Array.from({ length: 5 }, (_, index) => ({ ...shortCourse.sections[0]!, id: `${index}` })) }
  assert.deepEqual(coursePreviewStats(longCourse), { sections: 5, steps: 10, collapsible: true })
  assert.equal(planDayDetails({ ...courseDay, course: longCourse }), '跟练 · 5 段 · 10 步')
  assert.equal(planDayDetails(restDay), '休息日')
})

test('较长的普通动作单日和多日计划保留短日的独立可选性', () => {
  const exercise: Exercise = { id: 'row', name: '划船', sets: 3, repsMin: 8, repsMax: 10, weightKg: 20, restSeconds: 60, progression: '' }
  const longDay: PlanDay = {
    title: '背部', type: 'train', exercises: Array.from({ length: 11 }, (_, index) => ({ ...exercise, id: String(index) })),
  }
  assert.equal(isLongPlanDay(longDay), true)
  assert.equal(isLongPlanDay({ ...longDay, exercises: [exercise] }), false)
  assert.equal(isLongPlanPreview(plan), false)
  assert.equal(isLongPlanPreview({ ...plan, days: [longDay] }), false)
  assert.equal(isLongPlanPreview({ ...plan, days: [restDay, longDay] }), true)
  assert.equal(isLongPlanPreview({ ...plan, days: Array.from({ length: 60 }, () => restDay) }), true)
  assert.equal(isLongPlanPreview(plan, longDay), true)
})
