import type { MealRanges, PlanExercise, PlanTemplate } from '../../core/types'
export type { PlanDay, PlanTemplate } from '../../core/types'

export interface NutritionTarget {
  ranges: MealRanges
  explanation: string
}

export interface Profile {
  nickname?: string
  heightCm?: number
  goal?: string
  reminderTime?: string
  aiConsent?: boolean
  nutritionTarget?: NutritionTarget
}

export interface Measurement {
  date: string
  weightKg: number
  note?: string
}

export type Exercise = PlanExercise

export interface Plan extends PlanTemplate {
  startDate: string
  scheduledDate: string
  cursor: number
  active: boolean
  activatedAt?: string
  appliedCoachTaskId?: string
}

export interface ActualSet {
  date: string
  weightKg: number
  reps: number
  startedAt?: string
  completedAt?: string
  actualRestSeconds?: number
  manual?: boolean
}

export interface WorkoutExercise {
  id: string
  name: string
  planned?: Exercise
  targetSets?: number
  restSeconds?: number
  actualSets: ActualSet[]
}

export interface ActiveSet {
  exerciseId: string
  startedAt: string
  weightKg: number
  reps: number
  actualRestSeconds?: number
}

export interface RestPeriod {
  exerciseId: string
  startedAt: string
  targetSeconds: number
}

export interface Workout {
  date: string
  title: string
  status: 'inProgress' | 'complete'
  startedAt?: string
  completedAt?: string
  lastActionDate?: string
  pausedUntil?: string
  planId?: string
  planCursor?: number
  scheduledDate?: string
  exercises: WorkoutExercise[]
  activeSet?: ActiveSet
  rest?: RestPeriod
}

export const profileId = 'main'
