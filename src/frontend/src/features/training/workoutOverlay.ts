import type { WorkoutOverlaySession } from '../../platform/workout-overlay'
import { courseStepName } from '../plans/coursePlan'
import type { Workout } from '../records/types'
import { courseSteps, currentCourseStep } from './courseWorkout'
import { currentTraining, nextExercise, restDeadline, restRecoveryGrace, trainingRecoveryWindow } from './workout'
import { setGoal } from './workoutResults'

export interface WorkoutOverlayRecord {
  id: string
  data: Workout
}

interface WorkoutOverlayCandidate {
  session: WorkoutOverlaySession
  expiresAt: number
  elapsedRest: boolean
}

function nonnegative(value: number | undefined, integer = false): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && (!integer || Number.isInteger(value)) ? value : null
}

function candidate(record: WorkoutOverlayRecord, ownerScope: string, now: number): WorkoutOverlayCandidate | undefined {
  const current = currentTraining([record], now)
  if (!current || current.startedAt > now || !record.id) return
  const { activity, startedAt } = current
  const { data } = record
  if (data.course) {
    const position = currentCourseStep(data, now)
    if (!position) return
    const { step, index } = position
    const steps = courseSteps(data.course)
    const nextAction = step.kind === 'rest'
      ? steps.slice(index + 1).find(({ step }) => step.kind !== 'rest')?.step : step
    const exerciseName = nextAction ? courseStepName(nextAction) : data.title
    const dueAt = step.kind === 'rest' ? position.dueAt ?? null : null
    const expiresAt = position.dueAt === undefined ? startedAt + trainingRecoveryWindow : position.dueAt + restRecoveryGrace
    if (now >= expiresAt) return
    return {
      expiresAt,
      elapsedRest: activity === 'elapsedRest',
      session: {
        ownerScope, workoutId: record.id, phase: step.kind === 'rest' ? 'rest' : 'set',
        exerciseName: step.kind === 'duration' ? `${exerciseName} · ${step.seconds} 秒` : exerciseName,
        setNumber: index + 1, targetSets: steps.length,
        weightKg: step.kind === 'rest' ? null : step.weightKg ?? null,
        reps: step.kind === 'reps' ? step.reps : null,
        startedAt, dueAt,
      },
    }
  }
  const set = data.activeSet
  const dueAt = set ? null : restDeadline(data)
  if (dueAt === undefined) return
  const expiresAt = dueAt === null ? startedAt + trainingRecoveryWindow : dueAt + restRecoveryGrace
  if (now >= expiresAt) return

  const exercise = set ? data.exercises.find(({ id }) => id === set.exerciseId) : nextExercise(data)
  if (!exercise || typeof exercise.name !== 'string' || !exercise.name.trim() || !Array.isArray(exercise.actualSets)) return
  const setNumber = exercise.actualSets.length + 1
  const targetSets = setGoal(exercise)
  const previous = exercise.actualSets[exercise.actualSets.length - 1]
  const min = nonnegative(exercise.planned?.repsMin, true)
  const max = nonnegative(exercise.planned?.repsMax, true)
  const plannedRange = !set && min !== null && max !== null && max > min ? { repsMin: min, repsMax: max } : undefined
  const nextReps = exercise.planned ? (min === max ? min : null) : nonnegative(previous?.reps ?? exercise.targetReps, true)
  return {
    expiresAt,
    elapsedRest: activity === 'elapsedRest',
    session: {
      ownerScope,
      workoutId: record.id,
      phase: set ? 'set' : 'rest',
      exerciseName: exercise.name,
      setNumber,
      weightKg: nonnegative(set ? set.weightKg : exercise.planned?.weightKg ?? previous?.weightKg ?? exercise.targetWeightKg),
      reps: set ? nonnegative(set.reps, true) : nextReps,
      ...plannedRange,
      targetSets: targetSets !== undefined && setNumber <= targetSets ? targetSets : null,
      startedAt,
      dueAt,
    },
  }
}

export function currentWorkoutOverlay(workouts: readonly WorkoutOverlayRecord[], ownerScope: string, now: number) {
  let latest: WorkoutOverlayCandidate | undefined
  for (const record of workouts) {
    const next = candidate(record, ownerScope, now)
    if (!next) continue
    if (!latest || (latest.elapsedRest && !next.elapsedRest) || (latest.elapsedRest === next.elapsedRest
      && next.session.startedAt > latest.session.startedAt)) latest = next
  }
  return latest
}
