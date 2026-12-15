import type { CoursePlan } from '../../core/types'
import { isCourseAction, parseCoursePlan } from '../plans/coursePlan'
import { localDate } from '../records/localDate'
import type { ActualSet, CourseWorkoutTimer, Workout } from '../records/types'
import { setPreparationMs } from './trainingTiming'

export function courseSteps(course: CoursePlan) {
  return course.sections.flatMap((section, sectionIndex) => section.steps.map((step) => ({
    section, sectionIndex, step,
  }))).map((position, index) => ({ ...position, index }))
}

export function prepareCourseWorkout(workout: Workout, input: unknown, now: number): Workout {
  const course = parseCoursePlan(input)
  if (!course) return workout
  const exercises = courseSteps(course).flatMap(({ step }) => isCourseAction(step) ? [{
    id: step.id, name: step.name, catalogId: step.catalogId, actualSets: [],
  }] : [])
  return startCourseStep({
    ...workout, exercises, course: { ...course, stepIndex: 0, rests: [] },
  }, 0, now)
}

function recordedMillis(timer: CourseWorkoutTimer) {
  return timer.spans.reduce((total, { start, end }) => total + end - start, 0)
}

export function currentCourseStep(workout: Workout, now: number) {
  const course = workout.course
  if (workout.status !== 'inProgress' || !course) return
  const position = courseSteps(course)[course.stepIndex]
  if (!position) return
  const timer = course.timer
  const runningSince = timer?.runningSince
  const savedMillis = timer ? recordedMillis(timer) : 0
  const activeMillis = runningSince === undefined ? 0 : Math.max(0, now - runningSince)
  const targetMillis = 'seconds' in position.step ? position.step.seconds * 1000 : undefined
  const elapsedMillis = targetMillis === undefined ? savedMillis + activeMillis : Math.min(savedMillis + activeMillis, targetMillis)
  const dueAt = runningSince !== undefined && targetMillis !== undefined ? runningSince + targetMillis - savedMillis : undefined
  return {
    ...position,
    timer,
    dueAt,
    elapsedSeconds: Math.floor(elapsedMillis / 1000),
    remainingSeconds: targetMillis === undefined ? undefined : Math.ceil((targetMillis - elapsedMillis) / 1000),
  }
}

export function startCourseStep(workout: Workout, index: number, now: number): Workout {
  const course = workout.course
  const current = course && currentCourseStep(workout, now)
  if (!course || !current || current.index !== index || workout.pausedUntil || current.timer?.runningSince !== undefined) return workout
  const start = current.step.kind === 'rest' ? now : now + setPreparationMs
  const timer = current.timer ?? { startedAt: start, spans: [] }
  return { ...workout, course: { ...course, timer: { ...timer, runningSince: start } } }
}

function stopClock(timer: CourseWorkoutTimer, end: number): CourseWorkoutTimer {
  const start = timer.runningSince
  if (start === undefined || end < start) return timer
  return { startedAt: timer.startedAt, spans: [...timer.spans, { start, end }] }
}

export function pauseCourseStep(workout: Workout, index: number, now: number): Workout {
  const course = workout.course
  const current = course && currentCourseStep(workout, now)
  if (!course || !current?.timer || current.index !== index || workout.pausedUntil
    || (current.dueAt !== undefined && now >= current.dueAt)) return workout
  const { runningSince, spans, startedAt } = current.timer
  if (runningSince !== undefined && now < runningSince) {
    const timer = spans.length ? { startedAt, spans } : undefined
    return { ...workout, course: { ...course, timer } }
  }
  const timer = stopClock(current.timer, now)
  return timer === current.timer ? workout : { ...workout, course: { ...course, timer } }
}

// A suspended view can settle its one known timer, but waits to start the following step.
export function continueCourseAtDeadline(dueAt: number, now: number, visibleSince: number) {
  return dueAt >= visibleSince && now >= dueAt && now - dueAt <= 2_000
}

export function completeCourseStep(workout: Workout, index: number, now: number, startNext: boolean, reps?: number,
  finishEarly = false): Workout {
  const course = workout.course
  const current = course && currentCourseStep(workout, now)
  if (!course || !current?.timer || current.index !== index || workout.pausedUntil) return workout
  const { step, timer, dueAt } = current
  if (timer.runningSince === undefined || now < timer.runningSince) return workout
  if (!finishEarly && dueAt !== undefined && now < dueAt) return workout
  if (step.kind === 'reps' && (reps === undefined || !Number.isSafeInteger(reps) || reps <= 0)) return workout
  const end = Math.min(dueAt ?? now, now)
  const recorded = stopClock(timer, end)
  const completedAt = new Date(end).toISOString()
  const result = {
    stepIndex: index, completedAt, date: localDate(new Date(end)),
    durationSeconds: Math.floor(recordedMillis(recorded) / 1000),
    spans: recorded.spans,
  }
  const next = {
    ...workout, lastActionDate: result.date,
    course: { ...course, stepIndex: index + 1, timer: undefined },
  }
  if (step.kind === 'rest') {
    next.course.rests = [...course.rests, result]
  } else {
    const exercise = workout.exercises.find(({ id }) => id === step.id)
    if (!exercise || exercise.actualSets.length) return workout
    const fields = { date: result.date, startedAt: new Date(timer.startedAt).toISOString(), completedAt, weightKg: step.weightKg ?? null }
    const action = { ...result, side: step.side }
    const actual: ActualSet = step.kind === 'reps'
      ? { ...fields, reps: reps!, course: { ...action, kind: step.kind } }
      : { ...fields, course: { ...action, kind: step.kind } }
    next.exercises = workout.exercises.map((entry) => entry.id === exercise.id ? { ...entry, actualSets: [actual] } : entry)
  }

  if (!currentCourseStep(next, now)) {
    if (!next.exercises.some(({ actualSets }) => actualSets.length)) return workout
    return { ...next, status: 'complete', completedAt }
  }
  return startNext ? startCourseStep(next, index + 1, now) : next
}
