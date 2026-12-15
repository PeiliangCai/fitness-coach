import type { CoursePlan } from '../../core/types'
import { courseActionCount, courseStepName, courseStepTarget, isCourseAction } from '../plans/coursePlan'
import { exerciseNameKey, type CatalogExercise } from '../plans/exerciseCatalog'
import { planDayAt, planRoundAt, planRounds, withLegacyLeave, type PlanSchedule } from '../plans/planSchedule'
import { moveDate } from '../records/localDate'
import type { ActualSet, Plan, PlanDay, PlanLeave, Workout } from '../records/types'
import { courseSteps } from './courseWorkout'
import { declaredTrainingAreas, exerciseTrainingArea, uniqueTrainingAreas } from './trainingAreas'
import { historySessionsOnDate, workoutHistorySessions, type ExerciseLogEntry, type TrainingHistorySession } from './trainingHistory'
import { courseSectionTrainingPhase, markedTrainingExercise, progressionTrainingPhase, trainingPhaseTitle, type TrainingPhase } from './trainingPhase'
import { recordedCourseActionSpans, recordedWorkoutTiming, trainingMillisOnDate, type TimeSpan } from './trainingTiming'
import { plannedSlotKey, uniquePlannedWorkouts } from './workout'

type WeekStatus = 'trained' | 'planned' | 'leave' | 'rest' | 'unrecorded' | 'unplanned'
type TrainingSource = 'plan' | 'free' | 'manual'
export type CalendarLeave = PlanLeave & { planId: string; planName: string }

// A paused or finished plan still contributes history, never a future slot.
export function calendarLeaves(
  plans: readonly { id: string; data: Plan }[],
  workouts: readonly { id: string; data: Workout }[],
): CalendarLeave[] {
  return plans.flatMap(({ id, data }) => {
    const history = withLegacyLeave(id, data, workouts).leaveHistory
    if (!Array.isArray(history)) return []
    return history.map((entry) => ({ ...entry, planId: id, planName: data.name }))
  })
}

interface DayExercise {
  key: string
  name: string
  area?: string
  sets: number
  target?: string
}

interface WeekDay {
  date: string
  status: WeekStatus
  areas: string[]
  phases: TrainingPhase[]
  exercises: DayExercise[]
  title?: string
  recordId?: string
  sets?: number
  courseActions?: number
  trainingSeconds?: number
  sessions: TrainingHistorySession[]
  sources?: TrainingSource[]
  schedules: DaySchedule[]
  leaves: CalendarLeave[]
}

interface DaySchedule {
  key: string
  day: PlanDay
  type: PlanDay['type']
  title: string
  planName?: string
  round?: number
  exercises: DayExercise[]
  areas: string[]
  phases: TrainingPhase[]
}

interface LoggedDay {
  exercises: Map<string, DayExercise>
  mainAreas: Set<string>
  phases: Set<TrainingPhase>
  timestampedSets: Set<string>
  sources: Set<TrainingSource>
  latest: { id: string; time: string }
  courseActions?: number
}

type ScheduledDay = PlanDay & { date: string; cursor: number; planId?: string; planName?: string; round?: number }
type SchedulePosition = { cursor: number; scheduledDate: string }

function courseExercisePhases(course: CoursePlan, dayPhase: TrainingPhase) {
  return courseSteps(course).map(({ section, step }) => {
    if (!isCourseAction(step)) return
    const marker = markedTrainingExercise(step.name)
    const phase = marker?.phase ?? courseSectionTrainingPhase(section.title) ?? dayPhase
    return { step, phase, lookupName: marker?.name ?? step.name }
  })
}

export function trainingWeekStart(date: string) {
  const weekday = new Date(date + 'T12:00:00').getDay()
  return moveDate(date, -((weekday + 6) % 7))
}

export function projectedPlanStart(position: SchedulePosition, today: string) {
  return position.scheduledDate < today ? today : position.scheduledDate
}

export function projectWeekPlan(
  source: readonly PlanDay[] | (PlanSchedule & { name?: string }),
  position: SchedulePosition,
  today: string,
  monday = trainingWeekStart(today),
  planId?: string,
): ScheduledDay[] {
  const plan: PlanSchedule & { name?: string } = 'days' in source ? source : { days: source }
  const start = projectedPlanStart(position, today)
  const scheduled: ScheduledDay[] = []
  for (let weekday = 0; weekday < 7; weekday += 1) {
    const date = moveDate(monday, weekday)
    if (date < start) continue
    // Date-only ISO values use UTC, so this counts calendar days across DST changes.
    const offset = (Date.parse(date) - Date.parse(start)) / 86_400_000
    const cursor = position.cursor + offset
    const day = planDayAt(plan, cursor)
    if (day) scheduled.push({
      ...day, date, cursor, planId, planName: plan.name,
      round: planRounds(plan) > 1 ? planRoundAt(plan, cursor) : undefined,
    })
  }
  return scheduled
}

export function summarizeTrainingWeek(
  today: string,
  workouts: readonly { id: string; data: Workout }[],
  scheduled: readonly ScheduledDay[],
  catalog: readonly CatalogExercise[],
  monday = trainingWeekStart(today),
  leaveHistory: readonly CalendarLeave[] = [],
) {
  const sunday = moveDate(monday, 6)
  const dates = Array.from({ length: 7 }, (_, index) => moveDate(monday, index))
  const logged = new Map<string, LoggedDay>()
  const completedDates = new Set<string>()
  const completedSlots = new Set<string>()
  const finishedSlots = new Set<string>()
  const trainingSpans: (readonly TimeSpan[])[] = []
  const sessions: TrainingHistorySession[] = []
  let hasTodayRecords = false
  let latest: { id: string; date: string; time: string } | undefined

  for (const { id, data } of uniquePlannedWorkouts(workouts)) {
    const timing = recordedWorkoutTiming(data)
    if (timing.spans.length) trainingSpans.push(timing.spans)
    const entries = new Map<ActualSet, ExerciseLogEntry>()
    const planAreas = data.planId ? declaredTrainingAreas(data.title) : []
    const dayPhase = trainingPhaseTitle(data.title) ?? 'main'
    const course = data.course?.sections?.length ? courseExercisePhases(data.course, dayPhase) : []
    const courseByExercise = new Map(course.flatMap((entry) => entry ? [[entry.step.id, entry] as const] : []))
    const source = data.planId ? 'plan' : data.title === '补记训练' ? 'manual' : 'free'
    const slot = plannedSlotKey(data.planId, data.planCursor)
    if (slot && data.status === 'complete') finishedSlots.add(slot)
    let lastSetDate = ''
    for (const exercise of data.exercises) {
      const key = exerciseNameKey(exercise.name)
      const marker = markedTrainingExercise(exercise.name)
      const plannedMarker = exercise.planned && markedTrainingExercise(exercise.planned.name)
      const exercisePhase = marker?.phase ?? plannedMarker?.phase ?? progressionTrainingPhase(exercise.planned?.progression) ?? dayPhase
      const exerciseArea = exerciseTrainingArea(catalog, marker?.name ?? exercise.name, exercise.catalogId)
        ?? (exercise.planned && exerciseTrainingArea(catalog, plannedMarker?.name ?? exercise.planned.name))
      const declaredArea = exercise.planned && planAreas.length === 1 ? planAreas[0] : undefined

      for (const set of exercise.actualSets) {
        if (!set.date || set.date > today) continue
        const action = set.course
        // A saved step index identifies the occurrence even when the exercise name repeats.
        const courseExercise = (action && course[action.stepIndex]) ?? courseByExercise.get(exercise.id)
        const phase = courseExercise?.phase ?? exercisePhase
        const area = exerciseArea ?? (phase === 'main' ? declaredArea : undefined)
        entries.set(set, { exerciseKey: key, name: exercise.name, area, set, timing: timing.sets.get(set) })
        if (set.date === today) hasTodayRecords = true
        if (set.date > lastSetDate) lastSetDate = set.date
        const time = set.completedAt ?? set.startedAt ?? ''
        if (!latest || set.date > latest.date || (set.date === latest.date && time > latest.time)) {
          latest = { id, date: set.date, time }
        }
        const actionSpans = action ? recordedCourseActionSpans(set) : []
        const actualDates = action ? dates.filter((date) => date <= today && (date === set.date
          || (trainingMillisOnDate(actionSpans, date) ?? 0) > 0)) : [set.date]
        for (const date of actualDates) {
          if (date < monday || date > sunday) continue
          let day = logged.get(date)
          if (!day) {
            day = {
              exercises: new Map(), mainAreas: new Set(), phases: new Set(), timestampedSets: new Set(), sources: new Set(),
              latest: { id, time },
            }
            logged.set(date, day)
          }
          day.sources.add(source)
          day.phases.add(phase)
          if (phase === 'main' && area) day.mainAreas.add(area)
          if (time > day.latest.time) day.latest = { id, time }

          const current = day.exercises.get(key) ?? { key, name: exercise.name, area, sets: 0 }
          current.area ??= area
          day.exercises.set(key, current)
          // A course action spanning midnight contributes time on both dates and one completed step.
          const setKey = JSON.stringify([slot, key, time, set.course?.stepIndex])
          if (date === set.date && (!time || !day.timestampedSets.has(setKey))) {
            current.sets += 1
            if (set.course) day.courseActions = (day.courseActions ?? 0) + 1
          }
          if (time) day.timestampedSets.add(setKey)
        }
      }
    }
    for (const session of workoutHistorySessions(id, data, timing, entries)) sessions.push(session)
    // A completed plan belongs to the date of its last actual set, even if it spans midnight.
    if (data.planId && data.status === 'complete' && lastSetDate >= monday && lastSetDate <= sunday) {
      completedDates.add(lastSetDate)
      completedSlots.add(slot ?? id)
    }
  }

  const schedule = new Map<string, DaySchedule[]>()
  const planDates = new Set(completedDates)
  const plannedSlots = new Set(completedSlots)
  for (const day of scheduled) {
    const { date, cursor, type, title, planId, planName, round } = day
    const slot = plannedSlotKey(planId, cursor)
    if (date < today || date < monday || date > sunday || (slot && finishedSlots.has(slot))) continue
    if (type === 'train' && day.course && !courseActionCount(day.course)) continue
    const daySchedules = schedule.get(date) ?? []
    const key = slot ?? JSON.stringify([date, cursor, daySchedules.length])
    const dayPhase = trainingPhaseTitle(title) ?? 'main'
    const exercises: (DayExercise & { phase: TrainingPhase })[] = type !== 'train' ? [] : day.course
      ? courseExercisePhases(day.course, dayPhase).flatMap((entry) => {
        if (!entry) return []
        const { step, lookupName, phase } = entry
        return [{
          key: step.id, name: courseStepName(step), sets: 1, target: courseStepTarget(step), phase,
          area: exerciseTrainingArea(catalog, lookupName, step.catalogId),
        }]
      })
      : day.exercises.map(({ id, name, sets, progression }) => {
        const marker = markedTrainingExercise(name)
        return {
          key: id, name, sets, area: exerciseTrainingArea(catalog, marker?.name ?? name),
          phase: marker?.phase ?? progressionTrainingPhase(progression) ?? dayPhase,
        }
      })
    const mainExercises = exercises.filter(({ phase }) => phase === 'main')
    const exerciseAreas = uniqueTrainingAreas(mainExercises.map(({ area }) => area))
    const hasUnknownArea = mainExercises.some(({ area }) => !area)
    const declaredAreas = type === 'train' ? declaredTrainingAreas(title) : []
    const areas = uniqueTrainingAreas([
      ...declaredAreas.filter((area) => hasUnknownArea || exerciseAreas.includes(area)),
      ...exerciseAreas,
    ])
    const phases = [...new Set(exercises.map(({ phase }) => phase))]
    daySchedules.push({ key, day, type, title, planName, round, exercises, areas, phases })
    schedule.set(date, daySchedules)
    if (type === 'train') {
      planDates.add(date)
      plannedSlots.add(key)
    }
  }

  function secondsOnDate(date: string): number | undefined {
    let total: number | undefined
    for (const spans of trainingSpans) {
      const millis = trainingMillisOnDate(spans, date)
      if (millis !== undefined) total = (total ?? 0) + millis
    }
    if (total !== undefined) return Math.floor(total / 1000)
  }

  const todaySeconds = secondsOnDate(today)
  const days = Array.from({ length: 7 }, (_, index): WeekDay => {
    const date = moveDate(monday, index)
    const trainingSeconds = date === today ? todaySeconds : date < today ? secondsOnDate(date) : undefined
    const daySessions = date <= today ? historySessionsOnDate(sessions, date) : []
    const actual = logged.get(date)
    const schedules = schedule.get(date) ?? []
    const leaves = date <= today ? leaveHistory.filter((entry) => entry.date === date) : []
    const trainingSchedules = schedules.filter(({ type }) => type === 'train')
    if (actual) {
      const exercises = [...actual.exercises.values()]
      return {
        date, status: 'trained', exercises, areas: [...actual.mainAreas], phases: [...actual.phases],
        sets: exercises.reduce((sum, exercise) => sum + exercise.sets, 0),
        ...(actual.courseActions ? { courseActions: actual.courseActions } : {}),
        trainingSeconds,
        sessions: daySessions,
        recordId: actual.latest.id,
        sources: [...actual.sources],
        schedules, leaves,
      }
    }

    if (trainingSchedules.length) {
      return {
        date, status: 'planned', title: trainingSchedules[0].title,
        exercises: trainingSchedules.flatMap(({ exercises }) => exercises),
        areas: uniqueTrainingAreas(trainingSchedules.flatMap(({ areas }) => areas)),
        phases: [...new Set(trainingSchedules.flatMap(({ phases }) => phases))],
        trainingSeconds, sessions: daySessions, schedules, leaves,
      }
    }
    return {
      date,
      status: leaves.length ? 'leave' : schedules.length ? 'rest' : date > today ? 'unplanned' : 'unrecorded',
      title: schedules[0]?.title,
      trainingSeconds,
      sessions: daySessions,
      schedules, leaves,
      areas: [],
      phases: [],
      exercises: [],
    }
  })

  return {
    days,
    latestId: latest?.id,
    todaySeconds: todaySeconds ?? (hasTodayRecords ? undefined : 0),
    sessionProgress: { completed: completedSlots.size, planned: plannedSlots.size },
    progress: {
      completedDays: completedDates.size,
      plannedDays: planDates.size,
      trainedDays: logged.size,
      loggedSets: days.reduce((sum, day) => sum + (day.sets ?? 0), 0),
    },
  }
}
