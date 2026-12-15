import type { CourseSide, CourseStep } from '../../../core/types'
import type { PlanDay, PlanTemplate } from '../../records/types'
import { validPlanRounds } from '../planSchedule'
import { parsePlanTemplate } from '../template'

export const sourceLengthLimit = 12_000
export const sourceLineLimit = 400
export const importStepLimit = 300
export type ImportKind = CourseStep['kind'] | 'unknown'

export interface ImportStep {
  id: string
  kind: ImportKind
  sourceLine?: number
  name: string
  target?: number | string
  side?: CourseSide
  weightKg?: number
  sets?: number | string
}
interface ImportSection { id: string; title: string; steps: ImportStep[] }
interface ImportDay { id: string; title: string; type: PlanDay['type']; sections: ImportSection[] }
export interface ImportDraft { name: string; repeatCount: number | string; days: ImportDay[] }

function object(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
}

function shortText(value: unknown) {
  if (typeof value === 'string') return value.trim().slice(0, 300)
  return ''
}

export function positiveNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function importStepValid(step: ImportStep) {
  if (step.kind === 'unknown') return false
  if (step.kind !== 'rest' && !step.name.trim()) return false
  if (step.kind !== 'open' && !positiveNumber(step.target)) return false
  if (step.kind !== 'rest' && step.weightKg !== undefined && (!Number.isFinite(step.weightKg) || step.weightKg < 0)) return false
  return step.kind === 'rest' || step.sets === undefined || (positiveNumber(step.sets) && step.sets <= 30)
}

export function decodeImportDraft(output: unknown, id: () => string): ImportDraft | undefined {
  const data = object(output)
  if (!data || !Array.isArray(data.days)) return
  const days: ImportDay[] = []
  for (const item of data.days) {
    const day = object(item)
    if (!day || (day.type !== 'train' && day.type !== 'rest') || !Array.isArray(day.sections)) return
    const sections: ImportSection[] = []
    for (const item of day.sections) {
      const section = object(item)
      if (!section || !Array.isArray(section.steps)) return
      const steps: ImportStep[] = []
      for (const item of section.steps) {
        const step = object(item)
        if (!step) return
        const { kind, sourceLine, name, target, side, weightKg, sets } = step
        if (kind !== 'reps' && kind !== 'duration' && kind !== 'rest' && kind !== 'open' && kind !== 'unknown') return
        steps.push({
          id: id(), kind, name: shortText(name),
          ...(positiveNumber(sourceLine) ? { sourceLine } : {}),
          ...(positiveNumber(target) ? { target } : {}),
          ...(side === 'left' || side === 'right' || side === 'both' ? { side } : {}),
          ...(typeof weightKg === 'number' && Number.isFinite(weightKg) && weightKg >= 0 ? { weightKg } : {}),
          ...(positiveNumber(sets) && sets <= 30 ? { sets } : {}),
        })
      }
      sections.push({ id: id(), title: shortText(section.title) || `第 ${sections.length + 1} 段`, steps })
    }
    days.push({ id: id(), type: day.type, title: shortText(day.title) || (day.type === 'rest' ? '休息日' : '跟练日'), sections })
  }
  return { name: shortText(data.name) || '截图训练计划', repeatCount: validPlanRounds(data.repeatCount) ? data.repeatCount : 1, days }
}

export function importDraftSteps(draft: ImportDraft) {
  return draft.days.flatMap((day) => day.sections.flatMap((section) => section.steps))
}

export function toImportedPlan(draft: ImportDraft): PlanTemplate | undefined {
  const sourceSteps = importDraftSteps(draft)
  const total = sourceSteps.reduce((count, step) => count + (step.kind !== 'rest' && typeof step.sets === 'number' ? step.sets : 1), 0)
  if (total > importStepLimit || sourceSteps.some((step) => !importStepValid(step))) return
  const days = draft.days.map(({ title, type, sections }) => ({
    title: title.trim(), type, exercises: [],
    ...(type === 'train' ? { course: { sections: sections.map((section) => ({
      id: section.id, title: section.title.trim(), steps: section.steps.flatMap((step): CourseStep[] => {
        if (step.kind === 'rest') return [{ id: step.id, kind: step.kind, seconds: Number(step.target) }]
        const common = { name: step.name.trim(), ...(step.side ? { side: step.side } : {}),
          ...(step.weightKg === undefined ? {} : { weightKg: step.weightKg }) }
        return Array.from({ length: typeof step.sets === 'number' ? step.sets : 1 }, (_, round): CourseStep => {
          const action = { ...common, id: round === 0 ? step.id : `${step.id}-${round + 1}` }
          if (step.kind === 'duration') return { ...action, kind: step.kind, seconds: Number(step.target) }
          if (step.kind === 'reps') return { ...action, kind: step.kind, reps: Number(step.target) }
          return { ...action, kind: 'open' }
        })
      }),
    })) } } : {}),
  }))
  return parsePlanTemplate({ name: draft.name.trim(), repeatCount: draft.repeatCount, days })
}
