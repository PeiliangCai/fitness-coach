import type { Plan, PlanDay, PlanTemplate, Workout } from '../records/types'
import { planDayAt, planRounds, schedulePosition } from '../plans/planSchedule'
import { parsePlanTemplate } from '../plans/template'
import type { CoachDraft } from './coachConversation'

export interface CoachPlanImportSelection {
  template: PlanTemplate
  personal?: { id: string; startDate: string }
}

export type CoachPlanSource =
  | { kind: 'personal'; planId: string; importedDraftId: string }
  | { kind: 'share' }

export function samePlanTemplate(first: unknown, second: unknown) {
  const template = parsePlanTemplate(first)
  return Boolean(template && JSON.stringify(template) === JSON.stringify(parsePlanTemplate(second)))
}

export function importedPlanBaseline(
  source: Extract<CoachPlanSource, { kind: 'personal' }>,
  current: Plan,
  drafts: ReadonlyMap<string, CoachDraft>,
) {
  const applied = current.appliedCoachTaskId && drafts.get(current.appliedCoachTaskId)
  if (applied && applied.source?.kind === 'personal' && applied.source.importedDraftId === source.importedDraftId
    && applied.source.planId === source.planId) return applied.proposal.plan
  return drafts.get(source.importedDraftId)?.proposal.plan
}

type ApplyImportedPlan =
  | { next: Plan }
  | { blocked: string }
  | { unchanged: true }

function dayIdentity(day: PlanDay) {
  return JSON.stringify([day.type, day.title])
}

function dayAnchors(day: PlanDay) {
  return [
    ...day.exercises.map(({ id }) => 'exercise:' + id),
    ...(day.course?.sections.flatMap((section) => ['section:' + section.id, ...section.steps.map(({ id }) => 'step:' + id)]) ?? []),
  ]
}

function movesDayAcrossProgress(before: Plan, after: PlanTemplate, used: number) {
  const completedInRound = used % before.days.length
  if (!completedInRound) return false
  const keys = before.days.map(dayIdentity)
  const nextKeys = after.days.map(dayIdentity)
  const owners = new Map<string, number>()
  before.days.forEach((day, index) => {
    for (const anchor of new Set(dayAnchors(day))) owners.set(anchor, owners.has(anchor) ? -1 : index)
  })
  return after.days.some((day, index) => {
    const isPast = index < completedInRound
    const candidates = dayAnchors(day).map((anchor) => owners.get(anchor) ?? -1).filter((owner) => owner >= 0)
    if (candidates.length) return candidates.some((owner) => (owner < completedInRound) !== isPast)
    const key = nextKeys[index]
    const previous = keys.indexOf(key)
    return previous !== -1 && previous === keys.lastIndexOf(key) && nextKeys.indexOf(key) === nextKeys.lastIndexOf(key)
      && (previous < completedInRound) !== isPast
  })
}

export function importedPlanUpdate(
  planId: string,
  current: Plan | undefined,
  baseline: PlanTemplate | undefined,
  revised: PlanTemplate,
  workouts: readonly { id: string; data: Workout }[],
  today: string,
  draftId: string,
): ApplyImportedPlan {
  if (!current) return { blocked: '原计划已删除。你可以另存这份草案。' }
  if (samePlanTemplate(current, revised)) return { unchanged: true }
  if (!samePlanTemplate(current, baseline)) return { blocked: '原计划已有其他修改。重新导入最新计划，或另存这份草案。' }

  const position = schedulePosition(planId, current, workouts, today)
  const underway = workouts.some(({ data }) =>
    data.planId === planId && data.planCursor === position.cursor && data.status === 'inProgress',
  )
  const used = Math.max(0, position.cursor - (current.cycleStartCursor ?? 0))
  if ((used || underway) && revised.days.length !== current.days.length) {
    return { blocked: '原计划已开始。每轮天数变化后可另存为新计划并设置开始日期。' }
  }
  if (revised.days.length * planRounds(revised) < used + Number(underway)) {
    return { blocked: '修改后的轮数会少于已开始的安排。请增加轮数，或另存为新计划。' }
  }
  if (movesDayAcrossProgress(current, revised, used)) {
    return { blocked: '新顺序会把已完成的安排移到当前轮的待练日期。可另存新计划，或等下一轮开始再应用。' }
  }
  const next: Plan = {
    ...current, ...revised, repeatCount: revised.repeatCount, cursor: position.cursor,
    scheduledDate: position.scheduledDate, appliedCoachTaskId: draftId,
  }
  if (underway) {
    const revisedCurrentDay = planDayAt(next, position.cursor)
    if (!position.day || !revisedCurrentDay
      || !samePlanTemplate({ name: '训练日', days: [position.day] }, { name: '训练日', days: [revisedCurrentDay] })) {
      return { blocked: '本次训练进行中。完成后可以将调整应用到后续训练。' }
    }
  }
  return { next }
}

export function importedPlanChanges(before: PlanTemplate, after: PlanTemplate) {
  const changes = new Set<string>()
  const change = (label: string, from: number | string | undefined, to: number | string | undefined) => {
    if (from !== to) changes.add(`${label} ${from ?? '未设定'} → ${to ?? '未设定'}`)
  }
  change('循环轮数', planRounds(before), planRounds(after))
  change('每轮天数', before.days.length, after.days.length)
  if (before.name !== after.name) changes.add(`计划名称改为「${after.name}」`)
  const oldOrder = before.days.map(dayIdentity)
  const newOrder = after.days.map(dayIdentity)
  if (oldOrder.length === newOrder.length && oldOrder.some((key, index) => key !== newOrder[index] && newOrder.includes(key))) {
    changes.add('已调整训练日顺序')
  }
  for (const [index, day] of after.days.entries()) {
    const previous = before.days.find((item) => item.title === day.title) ?? before.days[index]
    if (!previous) continue
    const dayLabel = `第 ${index + 1} 天`
    if (previous.type !== day.type) changes.add(`${dayLabel}改为${day.type === 'rest' ? '休息' : '训练'}`)
    const beforeExercises = new Map(previous.exercises.map((exercise) => [exercise.id, exercise]))
    for (const exercise of day.exercises) {
      const old = beforeExercises.get(exercise.id)
      if (!old) {
        changes.add(`${dayLabel}新增${exercise.name}`)
        continue
      }
      beforeExercises.delete(exercise.id)
      if (old.name !== exercise.name) changes.add(`${dayLabel}的${old.name}换为${exercise.name}`)
      change(`${exercise.name}重量`, `${old.weightKg} kg`, `${exercise.weightKg} kg`)
      change(`${exercise.name}组数`, old.sets, exercise.sets)
      change(`${exercise.name}次数`, `${old.repsMin}–${old.repsMax} 次`, `${exercise.repsMin}–${exercise.repsMax} 次`)
      change(`${exercise.name}间歇`, `${old.restSeconds} 秒`, `${exercise.restSeconds} 秒`)
    }
    for (const exercise of beforeExercises.values()) changes.add(`${dayLabel}移除${exercise.name}`)
    const beforeSteps = new Map(previous.course?.sections.flatMap(({ steps }) => steps.map((step) => [step.id, step])) ?? [])
    for (const step of day.course?.sections.flatMap(({ steps }) => steps) ?? []) {
      const old = beforeSteps.get(step.id)
      const stepName = step.kind === 'rest' ? `${dayLabel}休息` : step.name
      if (!old) {
        changes.add(`${dayLabel}新增${step.kind === 'rest' ? '休息' : stepName}`)
        continue
      }
      beforeSteps.delete(step.id)
      if (old.kind !== 'rest' && step.kind !== 'rest') {
        if (old.name !== step.name) changes.add(`${dayLabel}的${old.name}换为${step.name}`)
        change(`${stepName}重量`, old.weightKg == null ? undefined : `${old.weightKg} kg`,
          step.weightKg == null ? undefined : `${step.weightKg} kg`)
      }
      if (old.kind === 'reps' && step.kind === 'reps') change(`${stepName}次数`, `${old.reps} 次`, `${step.reps} 次`)
      if ('seconds' in old && 'seconds' in step) change(`${stepName}时长`, `${old.seconds} 秒`, `${step.seconds} 秒`)
    }
    for (const step of beforeSteps.values()) changes.add(`${dayLabel}移除${step.kind === 'rest' ? '休息' : step.name}`)
  }
  return [...changes]
}
