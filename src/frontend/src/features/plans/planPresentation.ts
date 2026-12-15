import type { CoursePlan } from '../../core/types'
import type { Plan, PlanDay, PlanTemplate } from '../records/types'
import { planRoundAt } from './planSchedule'

export const retainedDayIndex = -1
export const maxInlineDayChoices = 7

export type PlanPreviewProgress = {
  currentDayIndex: number
  currentRound?: number
  retainedDay?: PlanDay
}

export function planPreviewProgress(plan: Plan, cursor: number): PlanPreviewProgress | undefined {
  if (!plan.active) return
  const start = plan.cycleStartCursor ?? 0
  if (cursor === start - 1 && plan.retainedDay) {
    return { currentDayIndex: retainedDayIndex, retainedDay: plan.retainedDay }
  }
  const currentRound = planRoundAt(plan, cursor)
  if (currentRound !== undefined) return { currentDayIndex: (cursor - start) % plan.days.length, currentRound }
}

export function coursePreviewStats(course: CoursePlan) {
  const sections = course.sections.length
  const steps = course.sections.reduce((count, section) => count + section.steps.length, 0)
  return { sections, steps, collapsible: sections > 4 || steps > 12 }
}

export function isLongPlanDay(day: PlanDay) {
  return day.course ? coursePreviewStats(day.course).collapsible : day.exercises.length > 10
}

export function isLongPlanPreview(template: PlanTemplate, retained?: PlanDay) {
  const days = template.days.length + Number(Boolean(retained))
  return days > maxInlineDayChoices
    || (days > 1 && (template.days.some(isLongPlanDay) || Boolean(retained && isLongPlanDay(retained))))
}

export function planDayType(day: PlanDay) {
  return day.course ? '跟练' : day.type === 'rest' ? '休息' : '训练'
}

export function planDayDetails(day: PlanDay) {
  if (day.course) {
    const { sections, steps } = coursePreviewStats(day.course)
    return `跟练 · ${sections} 段 · ${steps} 步`
  }
  return day.type === 'rest' ? '休息日' : `训练 · ${day.exercises.length} 个动作`
}
