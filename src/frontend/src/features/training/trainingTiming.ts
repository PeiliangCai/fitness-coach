import { localDate, moveDate } from '../records/localDate'
import type { ActualSet, Workout } from '../records/types'

export interface SetTiming {
  durationSeconds?: number
  intervalSeconds?: number
  firstInSession?: boolean
}

export interface SetLogEntry {
  set: ActualSet
  timing?: SetTiming
}

export interface TimeSpan {
  start: number
  end: number
}

export interface TimedWorkoutSession extends TimeSpan {
  actualSets: ActualSet[]
}

export const setPreparationMs = 3_000

function timestamp(value?: string | null) {
  return value ? Date.parse(value) : NaN
}

function elapsedMillis(start: number, end: number): number | undefined {
  const millis = end - start
  if (Number.isFinite(millis) && millis >= 0) return millis
}

function recordedInterval(set: ActualSet) {
  const { actualRestSeconds: seconds } = set
  if (seconds !== undefined && Number.isInteger(seconds) && seconds >= 0) return seconds
}

function courseActionEnd(set: ActualSet) {
  const completedAt = timestamp(set.completedAt)
  return Number.isFinite(completedAt) ? completedAt : timestamp(set.course?.completedAt)
}

export function recordedCourseActionSpans(set: ActualSet): readonly TimeSpan[] {
  const recorded = set.course?.spans?.filter(({ start, end }) => elapsedMillis(start, end) !== undefined)
  if (recorded?.length) return recorded

  const start = timestamp(set.startedAt)
  const end = courseActionEnd(set)
  return elapsedMillis(start, end) === undefined ? [] : [{ start, end }]
}

function courseSessionSpan(actualSets: ActualSet[]): TimedWorkoutSession | undefined {
  const first = actualSets[0]
  const last = actualSets.at(-1)
  if (!first || !last) return

  // Course exercises are saved in step order. Rest results and preparation are outside the action log.
  const firstSpans = recordedCourseActionSpans(first)
  const lastSpans = last === first ? firstSpans : recordedCourseActionSpans(last)
  const start = firstSpans.length ? firstSpans.reduce((earliest, span) => Math.min(earliest, span.start), Infinity)
    : timestamp(first.startedAt)
  const end = lastSpans.length ? lastSpans.reduce((latest, span) => Math.max(latest, span.end), -Infinity)
    : courseActionEnd(last)
  if (elapsedMillis(start, end) !== undefined) return { start, end, actualSets }
}

function courseStepPauses(spans: readonly TimeSpan[] = []): TimeSpan[] {
  const ordered = spans.filter(({ start, end }) => elapsedMillis(start, end) !== undefined)
    .sort((a, b) => a.start - b.start)
  const pauses: TimeSpan[] = []
  let previousEnd = ordered[0]?.end ?? 0
  for (const span of ordered.slice(1)) {
    if (span.start > previousEnd) pauses.push({ start: previousEnd, end: span.start })
    previousEnd = Math.max(previousEnd, span.end)
  }
  return pauses
}

function courseSpansWithoutPauses(session: TimedWorkoutSession, pauses: TimeSpan[]): TimedWorkoutSession[] {
  const { end, actualSets } = session
  const spans: TimedWorkoutSession[] = []
  let start = session.start
  for (const pause of pauses.sort((a, b) => a.start - b.start)) {
    if (pause.start >= end) break
    if (pause.end <= start) continue
    if (pause.start > start) spans.push({ start, end: pause.start, actualSets })
    start = Math.min(pause.end, end)
  }
  spans.push({ start, end, actualSets })
  return spans
}

export function intervalStartForSet(workout: Workout, now: Date, openedAt?: number, recoveredRest = false): string | null {
  if (workout.timingInterrupted || workout.pausedUntil) return null
  let latest = -Infinity
  let value: string | null = null
  for (const exercise of workout.exercises) {
    for (const set of exercise.actualSets) {
      const end = timestamp(set.completedAt)
      if (set.manual || !set.completedAt || end <= latest || elapsedMillis(end, now.getTime()) === undefined) continue
      latest = end
      value = set.completedAt
    }
  }
  if (!value) return null
  const previousDate = localDate(new Date(latest))
  const today = localDate(now)
  if (previousDate === today) return value
  const keptInView = openedAt !== undefined && openedAt <= latest
  const continuingRest = recoveredRest && timestamp(workout.rest?.startedAt) === latest
  return today === moveDate(previousDate, 1) && (keptInView || continuingRest) ? value : null
}

export function recordedWorkoutTiming(workout: Workout): {
  sets: Map<ActualSet, SetTiming>; spans: TimedWorkoutSession[]; courseBounds?: TimeSpan
} {
  const sets = new Map<ActualSet, SetTiming>()
  const spans: TimedWorkoutSession[] = []
  if (workout.course) {
    const actualSets = workout.exercises.flatMap(({ actualSets }) => actualSets.filter(({ manual }) => !manual))
    for (const set of actualSets) {
      if (set.course) sets.set(set, { durationSeconds: set.course.durationSeconds })
    }
    const courseBounds = courseSessionSpan(actualSets)
    if (!courseBounds) return { sets, spans }

    // Only gaps between recorded spans of the same step indicate a pause.
    const pauses = [
      ...actualSets.flatMap((set) => courseStepPauses(set.course?.spans)),
      ...(workout.course.rests ?? []).flatMap((rest) => courseStepPauses(rest.spans)),
    ]
    return { sets, spans: courseSpansWithoutPauses(courseBounds, pauses), courseBounds }
  }
  const completed: { set: ActualSet; start: number; end: number }[] = []
  let hasUntimedSets = false
  for (const exercise of workout.exercises) {
    for (const set of exercise.actualSets) {
      if (set.manual) {
        sets.set(set, { intervalSeconds: recordedInterval(set) })
        continue
      }
      const end = timestamp(set.completedAt)
      if (!Number.isFinite(end)) {
        hasUntimedSets = true
        sets.set(set, { intervalSeconds: recordedInterval(set) })
        continue
      }
      completed.push({ set, start: timestamp(set.startedAt), end })
    }
  }
  completed.sort((a, b) => a.end - b.end || a.start - b.start)

  let previousEnd: number | undefined
  let latestEnd: number | undefined
  for (const { set, start, end } of completed) {
    if (end !== latestEnd) {
      previousEnd = latestEnd
      latestEnd = end
    }
    const duration = elapsedMillis(start, end)
    const timing: SetTiming = { intervalSeconds: recordedInterval(set) }
    let intervalStart = timestamp(set.intervalStartedAt)
    if (set.intervalStartedAt === null) {
      timing.firstInSession = true
      timing.intervalSeconds = undefined
    } else if (set.intervalStartedAt === undefined && Number.isFinite(start)) {
      const preceding = previousEnd === undefined ? undefined : elapsedMillis(previousEnd, start)
      if (previousEnd !== undefined && preceding !== undefined && localDate(new Date(previousEnd)) === localDate(new Date(start))
        && (timing.intervalSeconds === undefined || Math.floor(preceding / 1000) === timing.intervalSeconds)) {
        intervalStart = previousEnd
      } else if (previousEnd === undefined && !hasUntimedSets && timing.intervalSeconds === undefined) {
        timing.firstInSession = true
      }
    }

    const interval = elapsedMillis(intervalStart, start)
    if (interval !== undefined) timing.intervalSeconds = Math.floor(interval / 1000)
    if (duration !== undefined) {
      timing.durationSeconds = Math.floor(duration / 1000)
      const sessionStart = interval === undefined ? start : intervalStart
      const session = spans[spans.length - 1]
      if (session && sessionStart <= session.end && (interval !== undefined || start < session.end || end === session.end)) {
        session.start = Math.min(session.start, sessionStart)
        session.end = end
        session.actualSets.push(set)
      } else {
        spans.push({ start: sessionStart, end, actualSets: [set] })
      }
    }
    sets.set(set, timing)
    previousEnd = end
  }
  return { sets, spans }
}

export function trainingMillisOnDate(spans: readonly TimeSpan[], date: string): number | undefined {
  const dayStart = Date.parse(`${date}T00:00:00`)
  const dayEnd = Date.parse(`${moveDate(date, 1)}T00:00:00`)
  const localSpans = spans.filter(({ start, end }) => start < dayEnd && end >= dayStart)
    .map(({ start, end }) => ({ start: Math.max(start, dayStart), end: Math.min(end, dayEnd) }))
    .sort((a, b) => a.start - b.start)
  if (!localSpans.length) return undefined

  let millis = 0
  let countedUntil = dayStart
  for (const { start, end } of localSpans) {
    millis += Math.max(0, end - Math.max(start, countedUntil))
    countedUntil = Math.max(countedUntil, end)
  }
  return millis
}

export function trainingSecondsOnDate(spans: readonly TimeSpan[], date: string): number | undefined {
  const millis = trainingMillisOnDate(spans, date)
  if (millis !== undefined) return Math.floor(millis / 1000)
}
