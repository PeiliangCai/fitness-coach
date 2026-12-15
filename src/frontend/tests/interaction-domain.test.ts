import assert from 'node:assert/strict'
import test from 'node:test'
import type { MealRanges } from '../src/core/types'
import { readProposal } from '../src/features/coach/coachTask'
import { parsePlanTemplate } from '../src/features/plans/template'
import { localDate, moveDate } from '../src/features/records/localDate'
import { addRanges } from '../src/features/records/nutrition'
import type { Plan, Workout } from '../src/features/records/types'
import {
  completeSet, nextExercise, plannedWorkout, postponePlan, restReminder, restTimer, schedulePosition, startSet,
} from '../src/features/training/workout'

const bench = {
  id: 'bench',
  name: '卧推',
  sets: 3,
  repsMin: 8,
  repsMax: 10,
  weightKg: 40,
  restSeconds: 120,
  progression: '每组稳定完成上限后小幅加重',
}
const plan: Plan = {
  name: '三天安排',
  days: [
    { title: '练胸', type: 'train', exercises: [bench] },
    { title: '休息', type: 'rest', exercises: [] },
    { title: '练背', type: 'train', exercises: [{ ...bench, id: 'row', name: '划船' }] },
  ],
  startDate: '2026-11-30',
  scheduledDate: '2026-11-30',
  cursor: 0,
  active: true,
}

test('跨日只处理最早未完成训练，请假从点击当天顺延后续休息和训练', () => {
  const friday = '2026-12-04'
  const overdue = schedulePosition('plan', plan, [], friday)
  assert.equal(overdue.day?.title, '练胸')
  assert.equal(overdue.scheduledDate, '2026-11-30')

  const moved = postponePlan(plan, overdue.cursor, friday)
  assert.equal(moved.startDate, '2026-11-30')
  assert.equal(moved.scheduledDate, '2026-12-05')
  assert.equal(moveDate(moved.scheduledDate, 1), '2026-12-06')
  assert.equal(moveDate(moved.scheduledDate, 2), '2026-12-07')

  const workout = plannedWorkout('plan', 0, moved.scheduledDate, plan.days[0], new Date(2026, 11, 5, 14))
  const finished = { id: 'first', data: { ...workout, status: 'complete' as const } }
  const rest = schedulePosition('plan', moved, [finished], '2026-12-06')
  assert.equal(rest.day?.type, 'rest')
  assert.equal(rest.scheduledDate, '2026-12-06')
  const next = schedulePosition('plan', moved, [finished], '2026-12-07')
  assert.equal(next.day?.title, '练背')
  assert.equal(next.scheduledDate, '2026-12-07')
})

test('退出恢复组间计时，开始下一组记录实测间歇且预填下一组的计划值', () => {
  const started = new Date(2026, 11, 5, 14)
  const finished = new Date(started.getTime() + 20_000)
  const second = new Date(finished.getTime() + 160_000)
  const workout = plannedWorkout('plan', 0, '2026-12-05', plan.days[0], started)
  const firstSet = startSet(workout, nextExercise(workout)!, started)
  const resting = completeSet(firstSet, 42.5, 7, finished)
  const reopened = JSON.parse(JSON.stringify(resting)) as Workout

  assert.equal(reopened.exercises[0].actualSets.length, 1)
  assert.equal(reopened.exercises[0].actualSets[0].date, localDate(finished))
  assert.equal(restReminder('first', reopened)?.dueAt, new Date(finished.getTime() + 120_000).toISOString())
  assert.deepEqual(restTimer(reopened, second), { elapsed: 160, seconds: 40, overtime: true })

  const inProgress = startSet(reopened, nextExercise(reopened)!, second)
  assert.equal(inProgress.exercises[0].actualSets.length, 1)
  assert.equal(inProgress.activeSet?.actualRestSeconds, 163)
  assert.equal(inProgress.activeSet?.weightKg, 40)
  assert.equal(inProgress.activeSet?.reps, 8)
  assert.equal(inProgress.rest, undefined)
  const secondSet = completeSet(inProgress, 40, 8, new Date(second.getTime() + 3_000))
  assert.equal(secondSet.exercises[0].actualSets[1].actualRestSeconds, 163)
})

test('导入和教练草案只接受训练模板字段和有效目标值', () => {
  const imported = parsePlanTemplate({ ...plan, privateNotes: '保留在原账号' })
  assert.deepEqual(imported, { name: plan.name, days: plan.days })
  const invalid = { ...plan, days: [{ ...plan.days[0], exercises: [{ ...bench, repsMin: 12 }] }] }
  assert.equal(parsePlanTemplate(invalid), undefined)
  const proposal = readProposal('review', { plan, rationale: '依照训练记录', evidence: ['第二组实测间歇'] })
  assert.equal(proposal?.plan?.name, plan.name)
  assert.deepEqual(proposal?.evidence, ['第二组实测间歇'])
})

test('每日区间可用修订估算替换原估算后重新加总', () => {
  const breakfast: MealRanges = { kcal: [200, 260], protein: [9, 12], carbs: [24, 32], fat: [5, 8] }
  const lunch: MealRanges = { kcal: [410, 510], protein: [20, 25], carbs: [38, 45], fat: [7, 10] }
  const first = addRanges([breakfast, lunch])
  const revisedLunch: MealRanges = { ...lunch, kcal: [420, 490], protein: [19, 24] }
  const revised = addRanges([breakfast, revisedLunch])
  assert.deepEqual(first.kcal, [610, 770])
  assert.deepEqual(revised.kcal, [620, 750])
  assert.deepEqual(revised.protein, [28, 36])
})
