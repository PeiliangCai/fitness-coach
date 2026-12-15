import 'fake-indexeddb/auto'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createClient, newId } from '../src/core/client'
import type { CloudRecord, Session } from '../src/core/types'
import { applyPlanReview, nextPlanReminder, planDayAt, planEditProgress, planRoundAt, schedulePosition, withLegacyLeave } from '../src/features/plans/planSchedule'
import { parsePlanTemplate } from '../src/features/plans/template'
import type { Exercise, Plan, PlanDay, Workout } from '../src/features/records/types'
import { calendarLeaves, projectWeekPlan, summarizeTrainingWeek } from '../src/features/training/weekActivity'
import { completeSet, plannedWorkout, postponePlan, restReminder, restTimer, startSet, uniquePlannedWorkouts, workoutCompletionChanges } from '../src/features/training/workout'
import { AccountStore } from '../src/storage/account-store'

const today = '2026-12-04'
const startedAt = new Date(`${today}T10:00:00`)
const doneAt = new Date(startedAt.getTime() + 20_000)
const bench: Exercise = {
  id: 'bench', name: '杠铃卧推', sets: 1, repsMin: 8, repsMax: 10, weightKg: 40, restSeconds: 30, progression: '',
}
const chest: PlanDay = { title: '胸部力量', type: 'train', exercises: [bench] }
const rest: PlanDay = { title: '休息', type: 'rest', exercises: [] }
const row = { ...bench, id: 'row', name: '划船' }
const back: PlanDay = { title: '背部力量', type: 'train', exercises: [row] }
const base = { active: true, startDate: today, cursor: 0, scheduledDate: today }
const a: Plan = { ...base, name: '三日训练', days: [chest, rest, back], repeatCount: 3 }
const b: Plan = { ...base, name: '备用力量', days: [{ ...chest, title: '辅助训练' }] }

function complete(id: string, cursor: number, planName: string, day: PlanDay): Workout {
  const draft = plannedWorkout(id, cursor, today, day, startedAt, { planName })
  return { ...completeSet(startSet(draft, draft.exercises[0], startedAt), 40, 8, doneAt), status: 'complete' }
}

test('并行计划各有待练和实绩，相同计划槽位只显示一次，不同计划可有同名同秒的实际组次', () => {
  const planA = { id: 'a', data: a }
  const planB = { id: 'b', data: b }
  const schedule = [planA, planB].flatMap(({ id, data }) => projectWeekPlan(data, schedulePosition(id, data, [], today), today, undefined, id))
  const initial = summarizeTrainingWeek(today, [], schedule, [])
  assert.deepEqual(initial.days[4].schedules.map(({ planName, title }) => [planName, title]), [
    [a.name, chest.title], [b.name, b.days[0].title],
  ])
  assert.deepEqual(initial.sessionProgress, { completed: 0, planned: 3 })

  const first = { id: 'legacy-a', data: complete('a', 0, a.name, chest) }
  const duplicate = { id: 'a-0', data: { ...first.data, status: 'inProgress' as const, exercises: [] } }
  assert.deepEqual(uniquePlannedWorkouts([first, duplicate]).map(({ id }) => id), ['legacy-a'])
  const position = schedulePosition('a', a, [first], today)
  assert.deepEqual([position.cursor, position.scheduledDate, position.day?.type], [1, '2026-12-05', 'rest'])
  assert.equal(schedulePosition('b', b, [first], today).day, b.days[0])
  assert.deepEqual(nextPlanReminder([planA, planB], [first], today), { workoutKey: 'b:0', scheduledDate: today })
  const afterFirst = summarizeTrainingWeek(today, [first], schedule, [])
  assert.equal(afterFirst.days[4].sessions[0]?.recordId, 'legacy-a')
  assert.deepEqual(afterFirst.days[4].schedules.map(({ planName }) => planName), [b.name])

  const second = { id: 'b-0', data: complete('b', 0, b.name, b.days[0]) }
  const finished = summarizeTrainingWeek(today, [first, duplicate, second], schedule, [])
  assert.deepEqual(finished.sessionProgress, { completed: 2, planned: 3 })
  assert.deepEqual(finished.days[4].sessions.map(({ recordId, planName }) => [recordId, planName]),
    [['legacy-a', a.name], ['b-0', b.name]])
  assert.equal(finished.days[4].sets, 2)
})

test('三轮按训练、休息、训练的原节奏排出九天，顺延只移动该计划后续各轮的日期', () => {
  const lastWeek = projectWeekPlan(a, schedulePosition('a', a, [], today), today, '2026-12-07', 'a')
  assert.deepEqual(lastWeek.map(({ date, cursor, type, round }) => [date, cursor, type, round]), [
    ['2026-12-07', 3, 'train', 2], ['2026-12-08', 4, 'rest', 2], ['2026-12-09', 5, 'train', 2],
    ['2026-12-10', 6, 'train', 3], ['2026-12-11', 7, 'rest', 3], ['2026-12-12', 8, 'train', 3],
  ])
  const shifted = postponePlan(a, 0, today)
  const shiftedWeek = projectWeekPlan(shifted, schedulePosition('a', shifted, [], today), today, '2026-12-07', 'a')
  assert.deepEqual(shiftedWeek.map(({ date, cursor }) => [date, cursor]), [
    ['2026-12-07', 2], ['2026-12-08', 3], ['2026-12-09', 4], ['2026-12-10', 5],
    ['2026-12-11', 6], ['2026-12-12', 7], ['2026-12-13', 8],
  ])
  assert.equal(schedulePosition('b', b, [], today).scheduledDate, today)
  assert.deepEqual(parsePlanTemplate(a), { name: a.name, days: a.days, repeatCount: 3 })
  assert.deepEqual(parsePlanTemplate({ ...a, repeatCount: 1 }), { name: a.name, days: a.days })
  for (const invalid of [0, 13, 1.5, '3']) assert.equal(parsePlanTemplate({ ...a, repeatCount: invalid }), undefined)
})

test('连续请假按天记录，跨周后可回看，暂停计划和更改训练名称不影响历史，分享不带请假数据', () => {
  const sunday = '2026-12-06'
  const monday = '2026-12-07'
  const first = postponePlan(a, 0, sunday)
  assert.equal(a.leaveHistory, undefined)
  assert.equal(postponePlan(first, 0, sunday), first)
  assert.equal(postponePlan(a, 1, today), a)
  const second = postponePlan(first, 0, monday)
  assert.equal(first.leaveHistory?.length, 1)
  assert.equal(second.scheduledDate, '2026-12-08')
  assert.deepEqual(parsePlanTemplate(second), parsePlanTemplate(a))
  const paused = { ...second, active: false, days: [back] }
  const leaves = calendarLeaves([{ id: 'a', data: paused }], [])
  const prior = summarizeTrainingWeek(monday, [], [], [], '2026-11-30', leaves)
  const current = summarizeTrainingWeek(monday, [], [], [], monday, leaves)
  assert.equal(prior.days[6].status, 'leave')
  assert.equal(prior.days[6].leaves[0].movedTo, monday)
  assert.equal(prior.days[6].leaves[0].title, chest.title)
  assert.equal(current.days[0].status, 'leave')
  assert.equal(current.days[0].leaves[0].movedTo, '2026-12-08')
  assert.equal(current.days[1].status, 'unplanned')
  assert.deepEqual(current.sessionProgress, { completed: 0, planned: 0 })
})

test('同日实练、其他待练、计划休息均可与请假并存，不计入计划分母或实练天数', () => {
  const leaveA = { id: 'a', data: postponePlan(a, 0, today) }
  const leaveB = { id: 'b', data: postponePlan(b, 0, today) }
  const leaves = calendarLeaves([leaveA], [])
  const pending = projectWeekPlan(b, schedulePosition('b', b, [], today), today, undefined, 'b')
  const first = summarizeTrainingWeek(today, [], pending, [], undefined, leaves)
  assert.equal(first.days[4].status, 'planned')
  assert.equal(first.days[4].leaves.length, 1)
  assert.deepEqual(first.sessionProgress, { completed: 0, planned: 1 })
  const logged = { id: 'b-0', data: complete('b', 0, b.name, chest) }
  const next = summarizeTrainingWeek(today, [logged], pending, [], undefined, leaves)
  assert.equal(next.days[4].status, 'trained')
  assert.equal(next.days[4].leaves[0].planId, 'a')
  assert.equal(next.progress.trainedDays, 1)
  assert.deepEqual(next.sessionProgress, { completed: 1, planned: 1 })
  const both = summarizeTrainingWeek(today, [], [{ ...rest, date: today, cursor: 0 }], [], undefined,
    calendarLeaves([leaveA, leaveB], []))
  assert.equal(both.days[4].status, 'leave')
  assert.equal(both.days[4].schedules[0].type, 'rest')
  assert.equal(both.days[4].leaves.length, 2)
  assert.equal(both.progress.trainedDays, 0)
})

test('旧版相邻训练日顺延一天可在完成训练后回看，跳过多日或复盘换计划不猜请假', () => {
  const saturday = '2026-12-05'
  const sunday = '2026-12-06'
  const plan = { ...a, days: [chest, back], cursor: 1, scheduledDate: sunday }
  const prev = { id: 'a-0', data: complete('a', 0, a.name, chest) }
  const leaves = calendarLeaves([{ id: 'a', data: plan }], [prev])
  assert.deepEqual(leaves, [{ planId: 'a', planName: a.name, date: saturday, movedTo: sunday, title: back.title }])
  assert.equal(plan.leaveHistory, undefined)
  assert.equal(withLegacyLeave('a', plan, []), plan)
  assert.equal(withLegacyLeave('b', plan, [prev]), plan)
  assert.equal(withLegacyLeave('a', a, [prev]), a)
  for (const other of [{ ...plan, days: a.days }, { ...plan, cycleStartCursor: 0 },
    { ...plan, scheduledDate: '2026-12-07' }, { ...plan, scheduledDate: saturday }]) {
    assert.deepEqual(calendarLeaves([{ id: 'a', data: other }], [prev]), [])
  }
  const current = { id: 'a-1', data: plannedWorkout('a', 1, sunday, back, new Date(sunday + 'T10:00:00')) }
  const changes = workoutCompletionChanges(current, { ...current.data, status: 'complete' },
    { id: 'a', data: plan }, [prev, current], sunday)
  const finished = changes.find(item => item.kind === 'plan')!
  assert.equal(finished.expected, plan)
  assert.deepEqual(calendarLeaves([{ id: 'a', data: finished.data as Plan }], [prev]), leaves)
})

test('复盘替换下一槽位，保留当前旧场及绝对槽位，新的轮数独立计数', () => {
  const current = { ...a, cursor: 4 }
  const position = schedulePosition('a', current, [], today)
  const updated = applyPlanReview(current, position, { name: '后续复盘', days: [back, rest], repeatCount: 2 }, today, 'draft')
  assert.equal(updated.cursor, 4)
  assert.equal(planDayAt(updated, 4), rest)
  assert.equal(planDayAt(updated, 5), back)
  assert.equal(planRoundAt(updated, 7), 2)
  assert.equal(planDayAt(updated, 9), undefined)
  assert.equal(planEditProgress('a', updated, [], today).lockStartDate, true)
  assert.equal(planEditProgress('a', { ...a, cursor: 4 }, [], today).lockLength, true)
})

test('还原已有 ID，两个客户端创建同槽只保存一条，并行训练的休息期限各自保存', async (t) => {
  const account: Session = { userId: 'fixture-training', token: 'fixture', phone: '+8619800000017' }
  const db = newId()
  const store = new AccountStore(db)
  const first = createClient({ store, online: () => false, background: false })
  const other = createClient({ store: new AccountStore(db), online: () => false, background: false })
  t.after(() => { first.dispose(); other.dispose() })
  await store.setSession(undefined, account)
  await Promise.all([first.initialize(), other.initialize()])
  const day = { ...chest, exercises: [bench, row] }
  const initialA = plannedWorkout('a', 0, today, day, startedAt, { planName: a.name, planRound: 1 })
  const resting = completeSet(startSet(initialA, initialA.exercises[0], startedAt), 40, 8, doneAt, 90)
  const cloud: CloudRecord = { kind: 'workout', id: 'existing-workout', version: 1, deleted: false, data: resting }
  // The view has not seen this sync yet. Preparation queries by plan and slot inside the write transaction.
  await store.merge(account, [cloud])
  assert.equal(first.get('workout', cloud.id), undefined)
  await first.prepareWorkout('a-0', { date: today, initial: initialA })
  assert.equal(first.get('workout', 'a-0'), undefined)
  assert.deepEqual(first.get('workout', cloud.id)?.data, resting)

  const initialB = plannedWorkout('b', 0, today, b.days[0], startedAt, { planName: b.name })
  await Promise.all([first.prepareWorkout('b-0', { date: today, initial: initialB }),
    other.prepareWorkout('b-0', { date: today, initial: initialB })])
  const ids = first.list<Workout>('workout').map(({ id }) => id).sort()
  assert.deepEqual(ids, ['b-0', cloud.id])
  const currentA = first.get<Workout>('workout', cloud.id)!.data
  const currentB = first.get<Workout>('workout', 'b-0')!.data
  assert.deepEqual(restReminder(cloud.id, currentA), { workoutId: cloud.id, dueAt: new Date(doneAt.getTime() + 90_000).toISOString() })
  assert.equal(restTimer(currentB, doneAt), undefined)
  assert.equal(await first.prepareWorkout('b-0', { date: '2026-12-05', initial: initialB }), undefined)
  assert.equal(first.get<Workout>('workout', 'b-0')?.data.date, today)
  assert.equal(first.get<Workout>('workout', 'b-0')?.data.scheduledDate, today)
  assert.equal(first.get<Workout>('workout', 'b-0')?.data.lastActionDate, '2026-12-05')
})
