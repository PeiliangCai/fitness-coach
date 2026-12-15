import type { Exercise, PlanDay, PlanTemplate } from '../records/types'
import { parseCoursePlan } from './coursePlan'
import { validPlanRounds } from './planSchedule'

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? value as Record<string, unknown> : undefined
}

function parseExercise(value: unknown): Exercise | undefined {
  const exercise = objectValue(value)
  if (!exercise) return undefined
  const { id, name, sets, repsMin, repsMax, weightKg, restSeconds, progression } = exercise
  if (typeof id !== 'string' || !id || typeof name !== 'string' || !name.trim()
    || typeof sets !== 'number' || !Number.isInteger(sets) || sets < 1
    || typeof repsMin !== 'number' || !Number.isInteger(repsMin) || repsMin < 1
    || typeof repsMax !== 'number' || !Number.isInteger(repsMax) || repsMax < repsMin
    || typeof weightKg !== 'number' || !Number.isFinite(weightKg) || weightKg < 0
    || typeof restSeconds !== 'number' || !Number.isInteger(restSeconds) || restSeconds < 0
    || typeof progression !== 'string') return undefined

  return { id, name, sets, repsMin, repsMax, weightKg, restSeconds, progression }
}

export function parsePlanTemplate(value: unknown): PlanTemplate | undefined {
  const template = objectValue(value)
  if (!template || typeof template.name !== 'string' || !template.name.trim()
    || !Array.isArray(template.days) || !template.days.length) return undefined
  const repeatCount = template.repeatCount
  if (repeatCount !== undefined && !validPlanRounds(repeatCount)) return undefined

  const days: PlanDay[] = []
  for (const entry of template.days) {
    const day = objectValue(entry)
    if (!day || typeof day.title !== 'string' || !day.title.trim()
      || (day.type !== 'train' && day.type !== 'rest') || !Array.isArray(day.exercises)) return undefined

    if ('course' in day) {
      const course = parseCoursePlan(day.course)
      if (!course || day.type !== 'train' || day.exercises.length) return undefined
      days.push({ title: day.title, type: day.type, exercises: [], course })
      continue
    }

    const exercises: Exercise[] = []
    if (day.type === 'train') {
      for (const value of day.exercises) {
        const exercise = parseExercise(value)
        if (!exercise || exercises.some(({ id }) => id === exercise.id)) return undefined
        exercises.push(exercise)
      }
      if (!exercises.length) return undefined
    }
    days.push({ title: day.title, type: day.type, exercises })
  }

  return { name: template.name, days, ...(repeatCount && repeatCount > 1 ? { repeatCount } : {}) }
}
