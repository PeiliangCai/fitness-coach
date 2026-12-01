import type { AiKind, AiTier, CoachMode } from '../../core/types'
import { parsePlanTemplate } from '../plans/template'
import { isMealRanges } from '../records/nutrition'
import type { NutritionTarget, PlanTemplate } from '../records/types'

export type CoachIntent = Exclude<AiKind, 'meal'>

export interface CoachInput {
  goal: string
  equipment?: string
  strength?: string
  recovery?: string
  availability?: string
  mealHabits?: string
  notes?: string
  workoutId?: string
}

export interface CoachTask {
  id: string
  intent: CoachIntent
  tier: AiTier
  input: CoachInput
}

export interface CoachProposal {
  plan?: PlanTemplate
  rationale?: string
  evidence: string[]
  nutrition?: NutritionTarget
}

export interface StoredCoachWork {
  task: CoachTask
  proposal?: CoachProposal
  cost?: number
  billingMode?: CoachMode
  planAdopted?: boolean
  nutritionAdopted?: boolean
}

export const coachIntents: { id: CoachIntent; label: string }[] = [
  { id: 'plan', label: '训练计划' },
  { id: 'review', label: '训练复盘' },
  { id: 'nutrition', label: '营养目标' },
]

function asNutrition(value: unknown): NutritionTarget | undefined {
  if (value && typeof value === 'object' && 'ranges' in value && 'explanation' in value
    && isMealRanges(value.ranges) && typeof value.explanation === 'string') {
    return { ranges: value.ranges, explanation: value.explanation }
  }
  return undefined
}

export function readProposal(intent: CoachIntent, value: unknown): CoachProposal | undefined {
  if (!value || typeof value !== 'object') return undefined
  if (intent === 'nutrition') {
    const nutrition = asNutrition(value)
    return nutrition ? { evidence: [], nutrition } : undefined
  }
  const output = value as Record<string, unknown>
  const plan = parsePlanTemplate(output.plan)
  const rationale = output.rationale
  const evidence = output.evidence
  if (!plan || typeof rationale !== 'string' || !Array.isArray(evidence)
    || !evidence.every((entry) => typeof entry === 'string')) return undefined

  return { plan, rationale, evidence, nutrition: asNutrition(output.nutrition) }
}

function cacheKey(userId: string) {
  return 'fitness-coach.coach-work.v1.' + userId
}

export function restoreCoachWork(userId: string): StoredCoachWork | undefined {
  try {
    const raw = localStorage.getItem(cacheKey(userId))
    if (!raw) return undefined
    const cached = JSON.parse(raw) as StoredCoachWork
    if (!cached.task?.id || !coachIntents.some(({ id }) => id === cached.task.intent)
      || (cached.task.tier !== 'basic' && cached.task.tier !== 'premium')
      || typeof cached.task.input?.goal !== 'string') return undefined
    return cached
  } catch {
    return undefined
  }
}

export function persistCoachWork(userId: string, work?: StoredCoachWork): boolean {
  try {
    if (work) localStorage.setItem(cacheKey(userId), JSON.stringify(work))
    else localStorage.removeItem(cacheKey(userId))
    return true
  } catch {
    return false
  }
}
