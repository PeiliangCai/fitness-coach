import { localDate } from '../records/localDate'
import type { ActualSet, Workout } from '../records/types'
import { recordedWorkoutTiming, trainingMillisOnDate, type SetLogEntry, type TimeSpan } from './trainingTiming'

export interface ExerciseLogEntry extends SetLogEntry {
  exerciseKey: string
  name: string
  area?: string
}

export interface TrainingHistorySession {
  key: string
  recordId: string
  title: string
  planName?: string
  planRound?: number
  start?: number
  end?: number
  durationSeconds?: number
  status: 'active' | 'open' | 'paused' | 'finished' | 'untimed'
  manual?: boolean
  course?: { spans: readonly TimeSpan[] }
  dates: Set<string>
  exercises: { key: string; name: string; area?: string; records: SetLogEntry[] }[]
}

function timestampedKey({ exerciseKey, set }: ExerciseLogEntry) {
  const time = set.completedAt ?? set.startedAt
  if (time) return `${exerciseKey}\u0000${time}\u0000${set.course?.stepIndex ?? ''}`
}

function groupExercises(entries: readonly ExerciseLogEntry[]) {
  const exercises = new Map<string, TrainingHistorySession['exercises'][number]>()
  const seen = new Set<string>()
  for (const entry of entries) {
    const { exerciseKey, name, area } = entry
    const key = timestampedKey(entry)
    if (key !== undefined && seen.has(key)) continue
    if (key !== undefined) seen.add(key)
    const exercise = exercises.get(exerciseKey) ?? { key: exerciseKey, name, area, records: [] }
    exercise.records.push(entry)
    exercises.set(exerciseKey, exercise)
  }
  return [...exercises.values()]
}

export function workoutHistorySessions(
  id: string,
  workout: Workout,
  timing: ReturnType<typeof recordedWorkoutTiming>,
  entries: ReadonlyMap<ActualSet, ExerciseLogEntry>,
): TrainingHistorySession[] {
  const identity = { recordId: id, title: workout.title, planName: workout.planName, planRound: workout.planRound }
  if (workout.course) {
    if (!entries.size) return []
    const { courseBounds, spans } = timing
    const status = workout.status === 'complete' ? (courseBounds ? 'finished' : 'untimed')
      : workout.pausedUntil || (workout.course.timer && workout.course.timer.runningSince === undefined) ? 'paused'
        : workout.course.timer ? 'active' : 'open'
    return [{
      ...identity, key: `${id}-course`, status,
      start: courseBounds?.start,
      end: courseBounds?.end,
      durationSeconds: courseBounds ? Math.floor(spans.reduce((total, { start, end }) => total + end - start, 0) / 1000) : undefined,
      course: { spans },
      exercises: groupExercises([...entries.values()]), dates: new Set([...entries.keys()].map(({ date }) => date)),
    }]
  }
  const used = new Set<string>()
  const sessions: TrainingHistorySession[] = timing.spans.map(({ start, end, actualSets }, index) => {
    const logged = actualSets.flatMap((set) => {
      const entry = entries.get(set)
      if (!entry) return []
      const key = timestampedKey(entry)
      if (key !== undefined) used.add(key)
      return [entry]
    })
    return {
      ...identity, key: `${id}-timed-${index}`, start, end, status: 'finished',
      durationSeconds: Math.floor((end - start) / 1000),
      exercises: groupExercises(logged), dates: new Set(logged.map(({ set }) => set.date)),
    }
  })

  const last = sessions[sessions.length - 1]
  const active = workout.status === 'inProgress' && !workout.pausedUntil ? workout.activeSet : undefined
  const activeStart = active ? Date.parse(active.startedAt) : NaN
  if (active && Number.isFinite(activeStart)) {
    const activeInterval = active.intervalStartedAt ? Date.parse(active.intervalStartedAt) : NaN
    if (last && last.end === activeInterval && activeStart >= last.end) {
      last.status = 'active'
      last.dates.add(localDate(new Date(activeStart)))
    } else {
      sessions.push({
        ...identity, key: `${id}-active`, start: activeStart, status: 'active',
        exercises: [], dates: new Set([localDate(new Date(activeStart))]),
      })
    }
  } else if (last && workout.status === 'inProgress') {
    last.status = workout.pausedUntil ? 'paused' : 'open'
  }

  const untimed = new Map<string, ExerciseLogEntry[]>()
  for (const entry of entries.values()) {
    const key = timestampedKey(entry)
    if (key !== undefined && used.has(key)) continue
    const date = entry.set.date
    const group = untimed.get(date) ?? []
    group.push(entry)
    untimed.set(date, group)
  }
  for (const [date, logged] of untimed) {
    const sessionsOnDate = historySessionsOnDate(sessions, date).filter(({ start }) => start !== undefined)
    const onlySession = sessionsOnDate.length === 1 ? sessionsOnDate[0] : undefined
    if (onlySession?.end !== undefined) {
      for (const exercise of groupExercises(logged)) {
        const existing = onlySession.exercises.find(({ key }) => key === exercise.key)
        if (existing) existing.records.push(...exercise.records)
        else onlySession.exercises.push(exercise)
      }
      onlySession.dates.add(date)
      continue
    }
    sessions.push({
      ...identity, key: `${id}-untimed-${date}`, status: 'untimed', dates: new Set([date]),
      manual: workout.title === '补记训练' || logged.every(({ set }) => set.manual), exercises: groupExercises(logged),
    })
  }
  const workoutStart = workout.startedAt ? Date.parse(workout.startedAt) : NaN
  if (!sessions.length && workout.planId && workout.status === 'inProgress' && Number.isFinite(workoutStart)) {
    sessions.push({
      ...identity, key: `${id}-open`, start: workoutStart, status: workout.pausedUntil ? 'paused' : 'open',
      exercises: [], dates: new Set([workout.date]),
    })
  }
  return sessions
}

export function historySessionsOnDate(sessions: readonly TrainingHistorySession[], date: string) {
  return sessions.filter(({ start, end, dates, course }) => {
    if (dates.has(date)) return true
    return start !== undefined && end !== undefined && trainingMillisOnDate(course?.spans ?? [{ start, end }], date) !== undefined
  }).sort((a, b) => (a.start ?? Infinity) - (b.start ?? Infinity))
}
