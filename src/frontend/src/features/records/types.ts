import type { CourseSection, CourseSide, MealRanges, PlanDay, PlanExercise, PlanTemplate } from '../../core/types'
export type { PlanDay, PlanTemplate } from '../../core/types'

export interface NutritionTarget {
  ranges: MealRanges
  explanation: string
  summary?: string
  basis?: string[]
  adjustment?: string
  energyEstimate?: 'reference' | 'personal'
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

export interface PlanLeave {
  date: string
  title: string
  movedTo: string
}

export interface Plan extends PlanTemplate {
  startDate: string
  scheduledDate: string
  cursor: number
  active: boolean
  activatedAt?: string
  cycleStartCursor?: number
  retainedDay?: PlanDay
  appliedCoachTaskId?: string
  leaveHistory?: PlanLeave[]
}

interface SetRecord {
  date: string
  startedAt?: string
  completedAt?: string
  actualRestSeconds?: number
  intervalStartedAt?: string | null
  manual?: boolean
}

export interface CourseTimeSpan {
  start: number
  end: number
}

export interface CourseStepResult {
  stepIndex: number
  completedAt: string
  date: string
  durationSeconds: number
  spans: CourseTimeSpan[]
}

type CourseActionResult = CourseStepResult & { side?: CourseSide }

export type ActualSet = SetRecord & (
  | { weightKg: number; reps: number; course?: never }
  | { weightKg: number | null; reps: number; course: CourseActionResult & { kind: 'reps' } }
  | { weightKg: number | null; reps?: never; course: CourseActionResult & { kind: 'duration' | 'open' } }
)

export interface CourseWorkoutTimer {
  startedAt: number
  runningSince?: number
  spans: CourseTimeSpan[]
}

export interface CourseWorkout {
  sections: CourseSection[]
  stepIndex: number
  timer?: CourseWorkoutTimer
  rests: CourseStepResult[]
}

export interface WorkoutExercise {
  id: string
  name: string
  catalogId?: string
  planned?: Exercise
  targetSets?: number
  targetReps?: number
  targetWeightKg?: number
  restSeconds?: number
  actualSets: ActualSet[]
}

export interface ActiveSet {
  exerciseId: string
  startedAt: string
  weightKg: number
  reps: number
  actualRestSeconds?: number
  intervalStartedAt?: string | null
  previousRest?: RestPeriod
}

export interface RestPeriod {
  exerciseId: string
  startedAt: string
  targetSeconds: number
  reminderSkipped?: true
  endedEarlyAt?: string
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
  planName?: string
  planRound?: number
  scheduledDate?: string
  timingInterrupted?: true
  exercises: WorkoutExercise[]
  course?: CourseWorkout
  nextExerciseId?: string
  activeSet?: ActiveSet
  rest?: RestPeriod
}

export const profileId = 'main'
