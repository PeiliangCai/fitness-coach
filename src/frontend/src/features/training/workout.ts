import type { RecordChange } from '../../core/types'
import type { RestReminder } from '../../platform/rest-alert'
import { courseStepName } from '../plans/coursePlan'
import { schedulePosition, withLegacyLeave } from '../plans/planSchedule'
import { localDate, moveDate } from '../records/localDate'
import type { ActualSet, Plan, PlanDay, RestPeriod, Workout, WorkoutExercise } from '../records/types'
import { currentCourseStep, prepareCourseWorkout } from './courseWorkout'
import { defaultExerciseChangeRestSeconds } from './trainingSettings'
import { intervalStartForSet, setPreparationMs } from './trainingTiming'

export { postponePlan, schedulePosition } from '../plans/planSchedule'

interface StoredWorkout {
  id: string
  data: Workout
}

export interface WorkoutPreparation {
  date: string
  exerciseId?: string
  initial?: Workout
}

export type TrainingActivity = 'set' | 'rest' | 'elapsedRest'
export const trainingRecoveryWindow = 2 * 60 * 60_000
export const freeWorkoutTitle = '自由训练'
export const restRecoveryGrace = 10 * 60_000
const legacyFreeWorkoutFields = new Set(['date', 'lastActionDate', 'title', 'startedAt', 'status', 'exercises'])
const dateOnly = /^\d{4}-\d{2}-\d{2}$/
const isoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

export function isLegacyEmptyFreeWorkout(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  const workout = value as Partial<Workout>
  return workout.title === freeWorkoutTitle && workout.status === 'inProgress'
    && Array.isArray(workout.exercises) && workout.exercises.length === 0
    && typeof workout.date === 'string' && dateOnly.test(workout.date)
    && typeof workout.lastActionDate === 'string' && dateOnly.test(workout.lastActionDate)
    && typeof workout.startedAt === 'string' && isoTimestamp.test(workout.startedAt)
    && Object.keys(value).every((field) => legacyFreeWorkoutFields.has(field))
}

export function currentTraining(workouts: readonly StoredWorkout[], now: number, selectedId?: string) {
  let active: { id: string; activity: TrainingActivity; startedAt: number } | undefined
  for (const { id, data } of workouts) {
    if (data?.status !== 'inProgress' || data.pausedUntil || data.completedAt || !Array.isArray(data.exercises)) continue
    if (data.course) {
      const step = currentCourseStep(data, now)
      const startedAt = step?.timer?.runningSince
      if (!step || startedAt === undefined || startedAt > now + setPreparationMs) continue
      const limit = step.dueAt === undefined ? startedAt + trainingRecoveryWindow : step.dueAt + (id === selectedId ? trainingRecoveryWindow : restRecoveryGrace)
      if (now > limit) continue
      const activity: TrainingActivity = step.step.kind === 'rest' && step.dueAt !== undefined
        ? now >= step.dueAt ? 'elapsedRest' : 'rest'
        : 'set'
      const current = { id, activity, startedAt }
      if (id === selectedId) return current
      if (!active || startedAt > active.startedAt) active = current
      continue
    }
    const position = data.activeSet ?? data.rest
    const exercise = data.exercises.find(({ id }) => id === position?.exerciseId)
    if (!position || !exercise) continue
    const startedAt = Date.parse(position.startedAt)
    if (!Number.isFinite(startedAt) || startedAt > now + (data.activeSet ? setPreparationMs : 0)) continue
    let activity: TrainingActivity = 'set'
    if (data.activeSet) {
      if (now - startedAt > trainingRecoveryWindow) continue
    } else {
      const rest = currentRest(data)
      if (!rest) continue
      const overtime = now - (startedAt + rest.targetSeconds * 1000)
      if (overtime > (id === selectedId ? trainingRecoveryWindow : restRecoveryGrace)) continue
      activity = overtime >= 0 ? 'elapsedRest' : 'rest'
    }
    const current = { id, activity, startedAt }
    if (id === selectedId) return current
    if (!active || startedAt > active.startedAt) active = current
  }
  return active
}

export function plannedSlotKey(planId?: string, cursor?: number) {
  if (planId && Number.isInteger(cursor)) return JSON.stringify([planId, cursor])
}

export function uniquePlannedWorkouts<T extends StoredWorkout>(workouts: readonly T[]): T[] {
  const slots = new Map<string, T>()
  const other: T[] = []
  for (const entry of workouts) {
    const key = plannedSlotKey(entry.data.planId, entry.data.planCursor)
    if (!key) {
      other.push(entry)
      continue
    }
    const existing = slots.get(key)
    if (!existing) {
      slots.set(key, entry)
      continue
    }
    const byCompletion = Number(entry.data.status === 'complete') - Number(existing.data.status === 'complete')
    const bySets = performedSets(entry.data) - performedSets(existing.data)
    const byCourseStep = (entry.data.course?.stepIndex ?? 0) - (existing.data.course?.stepIndex ?? 0)
    const byStart = (existing.data.startedAt ?? '').localeCompare(entry.data.startedAt ?? '')
    if ((byCompletion || bySets || byCourseStep || byStart || existing.id.localeCompare(entry.id)) > 0) slots.set(key, entry)
  }
  return [...slots.values(), ...other]
}

export function plannedWorkout(
  planId: string,
  cursor: number,
  scheduledDate: string,
  day: PlanDay,
  now: Date,
  planDetails?: Pick<Workout, 'planName' | 'planRound'>,
): Workout {
  const workout: Workout = {
    title: day.title,
    date: localDate(now),
    lastActionDate: localDate(now),
    startedAt: now.toISOString(),
    status: 'inProgress',
    planId,
    planCursor: cursor,
    ...planDetails,
    scheduledDate,
    exercises: day.exercises.map((exercise) => ({
      id: exercise.id,
      name: exercise.name,
      planned: { ...exercise },
      actualSets: [],
    })),
  }
  return day.course ? prepareCourseWorkout(workout, day.course, now.getTime()) : workout
}

export function expectedSets(exercise: WorkoutExercise): number {
  return exercise.planned?.sets ?? exercise.targetSets ?? 1
}

export function hasPendingSets(exercise: WorkoutExercise): boolean {
  return Array.isArray(exercise.actualSets) && exercise.actualSets.length < expectedSets(exercise)
}

export function nextExercise(workout: Workout): WorkoutExercise | undefined {
  const selected = workout.exercises.find((exercise) => exercise.id === workout.nextExerciseId && hasPendingSets(exercise))
  return selected ?? workout.exercises.find(hasPendingSets)
}

export function selectNextExercise(workout: Workout, exerciseId: string, now = new Date(),
  changeRestSeconds = defaultExerciseChangeRestSeconds): Workout {
  if (workout.course || workout.status !== 'inProgress' || workout.activeSet || nextExercise(workout)?.id === exerciseId) return workout
  if (!workout.exercises.some((exercise) => exercise.id === exerciseId && hasPendingSets(exercise))) return workout
  const selected = { ...workout, nextExerciseId: exerciseId }
  const rest = workout.rest
  const source = rest && workout.exercises.find(({ id }) => id === rest.exerciseId)
  if (!rest || rest.endedEarlyAt || !source) return selected
  const exerciseChanged = source.id !== exerciseId
  const targetSeconds = exerciseChanged ? changeRestSeconds : sameExerciseRestSeconds(source)
  if (targetSeconds === rest.targetSeconds) return selected
  const elapsed = now.getTime() - Date.parse(rest.startedAt)
  const reachedDeadline = (seconds: number) => seconds > 0 && elapsed >= seconds * 1000
  return {
    ...selected,
    rest: {
      ...rest,
      targetSeconds,
      // A rest period that has already reached a deadline cannot alert again after selecting another exercise.
      ...(reachedDeadline(rest.targetSeconds) || reachedDeadline(targetSeconds) ? { reminderSkipped: true } : {}),
    },
  }
}

export function elapsedSince(since: string, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - new Date(since).getTime()) / 1000))
}

export function restTimer(workout: Workout, now: Date) {
  const rest = currentRest(workout)
  if (!rest) return undefined
  const elapsed = elapsedSince(rest.startedAt, now)
  const remaining = rest.targetSeconds - elapsed
  return {
    elapsed,
    seconds: Math.abs(remaining),
    overtime: remaining <= 0,
  }
}

export function endRestEarly(workout: Workout, now: Date): Workout {
  const rest = currentRest(workout)
  if (!rest || now.getTime() >= Date.parse(rest.startedAt) + rest.targetSeconds * 1000) return workout
  return { ...workout, rest: { ...rest, endedEarlyAt: now.toISOString(), reminderSkipped: true } }
}

export function suggestedSet(exercise: WorkoutExercise) {
  const previous = exercise.actualSets[exercise.actualSets.length - 1]
  return {
    weightKg: exercise.planned?.weightKg ?? previous?.weightKg ?? exercise.targetWeightKg ?? 0,
    reps: exercise.planned?.repsMin ?? previous?.reps ?? exercise.targetReps ?? 10,
  }
}

export function startSet(workout: Workout, exercise: WorkoutExercise, now: Date, openedAt?: number): Workout {
  if (workout.course || workout.status !== 'inProgress' || workout.activeSet || (workout.pausedUntil && workout.pausedUntil > localDate(now))) return workout
  const current = workout.exercises.find(({ id }) => id === exercise.id)
  if (!current) return workout
  const rest = workout.rest
  const recoveredRest = rest && rest.targetSeconds > 0 && Number.isFinite(rest.targetSeconds)
    && (openedAt ?? now.getTime()) - (rest.endedEarlyAt ? Date.parse(rest.endedEarlyAt)
      : Date.parse(rest.startedAt) + rest.targetSeconds * 1000) <= restRecoveryGrace
  const intervalStartedAt = intervalStartForSet(workout, now, openedAt, recoveredRest)
  const start = new Date(now.getTime() + setPreparationMs)
  return {
    ...workout,
    ...(hasPendingSets(current) && nextExercise(workout)?.id !== current.id ? { nextExerciseId: current.id } : {}),
    rest: undefined,
    activeSet: {
      exerciseId: current.id,
      startedAt: start.toISOString(),
      ...suggestedSet(current),
      intervalStartedAt,
      ...(intervalStartedAt ? { actualRestSeconds: elapsedSince(intervalStartedAt, start) } : {}),
      ...(rest ? { previousRest: rest } : {}),
    },
  }
}

export function cancelSet(workout: Workout, now: Date): Workout {
  const active = workout.activeSet
  if (!active) return workout
  const rest = active.previousRest
  if (now.getTime() < Date.parse(active.startedAt) && rest) {
    const expired = Date.parse(rest.startedAt) + rest.targetSeconds * 1000 <= now.getTime()
    return { ...workout, activeSet: undefined, rest: expired ? { ...rest, reminderSkipped: true } : rest }
  }
  return { ...workout, activeSet: undefined }
}

function sameExerciseRestSeconds(exercise: WorkoutExercise): number {
  return exercise.planned?.restSeconds ?? exercise.restSeconds ?? 90
}

export function completeSet(workout: Workout, weightKg: number, reps: number, now: Date,
  changeRestSeconds = defaultExerciseChangeRestSeconds): Workout {
  const active = workout.activeSet
  if (!active || now.getTime() < Date.parse(active.startedAt)) return workout
  const exercise = workout.exercises.find(({ id }) => id === active.exerciseId)
  if (!exercise) return workout

  const actual: ActualSet = {
    date: localDate(now),
    startedAt: active.startedAt,
    completedAt: now.toISOString(),
    weightKg,
    reps,
    ...(active.actualRestSeconds !== undefined ? { actualRestSeconds: active.actualRestSeconds } : {}),
    ...(active.intervalStartedAt !== undefined ? { intervalStartedAt: active.intervalStartedAt } : {}),
  }
  const updated = appendSet(workout, exercise.id, actual)
  const next = nextExercise(updated)
  return {
    ...updated,
    activeSet: undefined,
    timingInterrupted: undefined,
    rest: next ? {
      exerciseId: exercise.id,
      startedAt: now.toISOString(),
      targetSeconds: next.id === exercise.id ? sameExerciseRestSeconds(exercise) : changeRestSeconds,
    } : undefined,
  }
}

export function appendSet(workout: Workout, exerciseId: string, actual: ActualSet): Workout {
  const exercise = workout.exercises.find(({ id }) => id === exerciseId)
  if (!exercise) return workout
  const updated = { ...exercise, actualSets: [...exercise.actualSets, actual] }
  return {
    ...workout,
    exercises: workout.exercises.map((exercise) => exercise.id === exerciseId ? updated : exercise),
    ...(workout.nextExerciseId === exerciseId && !hasPendingSets(updated) ? { nextExerciseId: undefined } : {}),
  }
}

export function performedSets(workout: Workout): number {
  return workout.exercises.reduce((sum, exercise) => sum + exercise.actualSets.length, 0)
}

export function workoutRecordCount(workout: Workout): string {
  return `${performedSets(workout)} ${workout.course ? '个跟练动作' : '组'}`
}

export function workoutCompletionChanges(
  record: StoredWorkout, updated: Workout, plan: { id: string; data: Plan } | undefined, workouts: readonly StoredWorkout[], today: string,
): RecordChange[] {
  const changes: RecordChange[] = [{ kind: 'workout', id: record.id, data: updated, expected: record.data }]
  const position = plan && schedulePosition(plan.id, plan.data, workouts, today)
  if (plan && position && position.cursor === record.data.planCursor) {
    changes.push({
      kind: 'plan', id: plan.id, expected: plan.data,
      data: {
        ...withLegacyLeave(plan.id, plan.data, workouts),
        cursor: position.cursor + 1, scheduledDate: moveDate(position.scheduledDate, 1),
      },
    })
  }
  return changes
}

export function isExerciseChangeRest(workout: Workout): boolean {
  const next = nextExercise(workout)
  return !!(workout.rest && next && workout.rest.exerciseId !== next.id)
}

function currentRest(workout: Workout): RestPeriod | undefined {
  const rest = workout.rest
  if (!rest || rest.endedEarlyAt || workout.status !== 'inProgress' || workout.activeSet || workout.completedAt || workout.pausedUntil ||
    !Number.isFinite(Date.parse(rest.startedAt)) || !Number.isFinite(rest.targetSeconds) || rest.targetSeconds < 0) return
  const exercise = workout.exercises?.find(({ id }) => id === rest.exerciseId)
  if (!exercise?.actualSets?.length || rest.targetSeconds === 0) return
  return rest
}

export function restDeadline(workout: Workout): number | undefined {
  const rest = currentRest(workout)
  if (!rest || !nextExercise(workout)) return
  const dueAt = new Date(Date.parse(rest.startedAt) + rest.targetSeconds * 1000).getTime()
  if (Number.isFinite(dueAt)) return dueAt
}

export function restReminder(workoutId: string, workout: Workout): RestReminder | null {
  if (workout.course) {
    if (workout.pausedUntil) return null
    const current = currentCourseStep(workout, 0)
    if (current?.dueAt === undefined) return null
    const dueAt = new Date(current.dueAt)
    if (!Number.isFinite(dueAt.getTime())) return null
    return {
      workoutId, dueAt: dueAt.toISOString(),
      course: current.step.kind === 'duration' ? { kind: 'duration', name: courseStepName(current.step) } : { kind: 'rest' },
      ...(current.timer?.runningSince !== undefined && current.timer.runningSince > current.dueAt - 3_000
        ? { voiceStartsAt: current.timer.runningSince } : {}),
    }
  }
  if (workout.rest?.reminderSkipped) return null
  const dueAt = restDeadline(workout)
  return dueAt === undefined ? null : { workoutId, dueAt: new Date(dueAt).toISOString() }
}
