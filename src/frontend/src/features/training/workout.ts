import { localDate, moveDate } from '../records/localDate'
import type { ActualSet, Plan, PlanDay, Workout, WorkoutExercise } from '../records/types'

interface StoredWorkout {
  id: string
  data: Workout
}

export function schedulePosition(planId: string, plan: Plan, workouts: StoredWorkout[], today: string) {
  let { cursor, scheduledDate } = plan

  while (cursor < plan.days.length) {
    const day = plan.days[cursor]
    const completed = workouts.some(({ data }) =>
      data.planId === planId && data.planCursor === cursor && data.status === 'complete',
    )
    if (!completed && (day.type === 'train' || scheduledDate >= today)) break
    cursor += 1
    scheduledDate = moveDate(scheduledDate, 1)
  }

  return { cursor, scheduledDate, day: plan.days[cursor] }
}

export function postponePlan(plan: Plan, cursor: number, today: string): Plan {
  return { ...plan, cursor, scheduledDate: moveDate(today, 1) }
}

export function plannedWorkout(
  planId: string,
  cursor: number,
  scheduledDate: string,
  day: PlanDay,
  now: Date,
): Workout {
  return {
    title: day.title,
    date: localDate(now),
    lastActionDate: localDate(now),
    startedAt: now.toISOString(),
    status: 'inProgress',
    planId,
    planCursor: cursor,
    scheduledDate,
    exercises: day.exercises.map((exercise) => ({
      id: exercise.id,
      name: exercise.name,
      planned: { ...exercise },
      actualSets: [],
    })),
  }
}

export function expectedSets(exercise: WorkoutExercise): number {
  return exercise.planned?.sets ?? exercise.targetSets ?? 1
}

export function nextExercise(workout: Workout): WorkoutExercise | undefined {
  return workout.exercises.find((exercise) => exercise.actualSets.length < expectedSets(exercise))
}

export function elapsedSince(since: string, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - new Date(since).getTime()) / 1000))
}

export function restTimer(workout: Workout, now: Date) {
  if (!workout.rest) return undefined
  const elapsed = elapsedSince(workout.rest.startedAt, now)
  const remaining = workout.rest.targetSeconds - elapsed
  return {
    elapsed,
    seconds: Math.abs(remaining),
    overtime: remaining <= 0,
  }
}

export function suggestedSet(exercise: WorkoutExercise) {
  const previous = exercise.actualSets[exercise.actualSets.length - 1]
  return {
    weightKg: exercise.planned?.weightKg ?? previous?.weightKg ?? 0,
    reps: exercise.planned?.repsMin ?? previous?.reps ?? 10,
  }
}

export function startSet(workout: Workout, exercise: WorkoutExercise, now: Date): Workout {
  if (workout.status !== 'inProgress' || workout.activeSet) return workout
  const associatedRest = workout.rest?.exerciseId === exercise.id ? workout.rest : undefined
  return {
    ...workout,
    rest: undefined,
    activeSet: {
      exerciseId: exercise.id,
      startedAt: now.toISOString(),
      ...suggestedSet(exercise),
      ...(associatedRest ? { actualRestSeconds: elapsedSince(associatedRest.startedAt, now) } : {}),
    },
  }
}

export function completeSet(workout: Workout, weightKg: number, reps: number, now: Date): Workout {
  const active = workout.activeSet
  if (!active) return workout
  const exercise = workout.exercises.find(({ id }) => id === active.exerciseId)
  if (!exercise) return workout

  const actual: ActualSet = {
    date: localDate(now),
    startedAt: active.startedAt,
    completedAt: now.toISOString(),
    weightKg,
    reps,
    ...(active.actualRestSeconds !== undefined ? { actualRestSeconds: active.actualRestSeconds } : {}),
  }
  const updated = appendSet(workout, exercise.id, actual)
  const targetSeconds = exercise.planned?.restSeconds ?? exercise.restSeconds ?? 90
  const continuesExercise = exercise.actualSets.length + 1 < expectedSets(exercise)
  return {
    ...updated,
    activeSet: undefined,
    rest: continuesExercise
      ? { exerciseId: exercise.id, startedAt: now.toISOString(), targetSeconds }
      : undefined,
  }
}

export function appendSet(workout: Workout, exerciseId: string, actual: ActualSet): Workout {
  return {
    ...workout,
    exercises: workout.exercises.map((exercise) => exercise.id === exerciseId
      ? { ...exercise, actualSets: [...exercise.actualSets, actual] }
      : exercise),
  }
}

export function performedSets(workout: Workout): number {
  return workout.exercises.reduce((sum, exercise) => sum + exercise.actualSets.length, 0)
}

export function restReminder(workoutId: string, workout: Workout) {
  if (!workout.rest) return null
  const dueAt = new Date(Date.parse(workout.rest.startedAt) + workout.rest.targetSeconds * 1000)
  return { workoutId, dueAt: dueAt.toISOString() }
}
