import { moveDate } from '../records/localDate'
import type { Plan, PlanDay, PlanTemplate, Workout } from '../records/types'

export const maxPlanRounds = 12

export function validPlanRounds(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= maxPlanRounds
}

export function planRounds(template: Pick<PlanTemplate, 'repeatCount'>) {
  return validPlanRounds(template.repeatCount) ? template.repeatCount : 1
}

export type PlanSchedule = Pick<Plan, 'repeatCount' | 'cycleStartCursor' | 'retainedDay'> & { days: readonly PlanDay[] }
type RecordedWorkout = { id: string; data: Workout }

export function planRoundAt(plan: PlanSchedule, cursor: number): number | undefined {
  if (!plan.days.length) return
  const offset = cursor - (plan.cycleStartCursor ?? 0)
  if (offset < 0 || offset >= plan.days.length * planRounds(plan)) return
  return Math.floor(offset / plan.days.length) + 1
}

export function planDayAt(plan: PlanSchedule, cursor: number) {
  const start = plan.cycleStartCursor ?? 0
  if (cursor === start - 1) return plan.retainedDay
  if (planRoundAt(plan, cursor) !== undefined) return plan.days[(cursor - start) % plan.days.length]
}

export function schedulePosition(planId: string, plan: Plan, workouts: readonly RecordedWorkout[], today: string) {
  let { cursor, scheduledDate } = plan
  const completed = new Set(workouts.flatMap(({ data }) =>
    data.planId === planId && data.status === 'complete' ? [data.planCursor] : [],
  ))
  let day = planDayAt(plan, cursor)
  while (day && (completed.has(cursor) || (day.type === 'rest' && scheduledDate < today))) {
    cursor += 1
    scheduledDate = moveDate(scheduledDate, 1)
    day = planDayAt(plan, cursor)
  }
  return { cursor, scheduledDate, day }
}

export function nextPlanReminder(plans: readonly { id: string; data: Plan }[], workouts: readonly RecordedWorkout[], today: string) {
  const next = plans.flatMap(({ id, data }) => {
    let { cursor, scheduledDate, day } = schedulePosition(id, data, workouts, today)
    while (day?.type === 'rest') {
      cursor += 1
      scheduledDate = moveDate(scheduledDate, 1)
      day = planDayAt(data, cursor)
    }
    if (!day) return []
    const alreadyTrained = workouts.some(({ data }) => data.planId === id && data.lastActionDate === today)
    if (alreadyTrained && scheduledDate <= today) scheduledDate = moveDate(today, 1)
    return [{ workoutKey: `${id}:${cursor}`, scheduledDate }]
  })
  return next.sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate))[0]
}

// Older clients only moved scheduledDate. Recover a single shift when the
// preceding slot finished on schedule. A gap in the calendar alone is ambiguous.
export function withLegacyLeave(planId: string, plan: Plan, workouts: readonly RecordedWorkout[]): Plan {
  if (plan.leaveHistory || plan.cycleStartCursor !== undefined || plan.cursor < 1
    || plan.scheduledDate !== moveDate(plan.startDate, plan.cursor + 1)) return plan
  const day = planDayAt(plan, plan.cursor)
  if (day?.type !== 'train') return plan
  const previousDate = moveDate(plan.scheduledDate, -2)
  const previous = workouts.some(({ data }) => data.planId === planId && data.planCursor === plan.cursor - 1
    && data.status === 'complete' && data.scheduledDate === previousDate && data.lastActionDate === previousDate)
  if (!previous) return plan
  return { ...plan, leaveHistory: [{ date: moveDate(plan.scheduledDate, -1), title: day.title, movedTo: plan.scheduledDate }] }
}

export function postponePlan(plan: Plan, cursor: number, today: string): Plan {
  const day = planDayAt(plan, cursor)
  if (day?.type !== 'train' || plan.scheduledDate > today) return plan
  const scheduledDate = moveDate(today, 1)
  const leaveHistory = (plan.leaveHistory ?? []).filter(({ date }) => date !== today)
  leaveHistory.push({ date: today, title: day.title, movedTo: scheduledDate })
  return { ...plan, cursor, scheduledDate, leaveHistory }
}

export function planEditProgress(planId: string, plan: Plan, workouts: readonly RecordedWorkout[], today: string) {
  const position = schedulePosition(planId, plan, workouts, today)
  const currentStarted = workouts.some(({ data }) => data.planId === planId && data.planCursor === position.cursor)
  const used = Math.max(0, position.cursor + Number(currentStarted) - (plan.cycleStartCursor ?? 0))
  return {
    position,
    lockedDays: Math.min(used, plan.days.length),
    lockLength: used > plan.days.length,
    lockStartDate: position.cursor > 0 || currentStarted,
    used,
  }
}

export function applyPlanReview(plan: Plan, position: ReturnType<typeof schedulePosition>, template: PlanTemplate, today: string, taskId: string): Plan {
  const tomorrow = moveDate(today, 1)
  return {
    ...plan,
    days: template.days,
    repeatCount: template.repeatCount,
    cursor: position.cursor,
    scheduledDate: !position.day && position.scheduledDate < tomorrow ? tomorrow : position.scheduledDate,
    cycleStartCursor: position.cursor + Number(Boolean(position.day)),
    retainedDay: position.day,
    appliedCoachTaskId: taskId,
  }
}
