import type { CourseActionStep, CoursePlan, CourseStep, PlanExercise } from '../../core/types'
import { additionalCourseSide, courseStepName, courseStepTarget, isCourseAction } from '../plans/coursePlan'

export function weekCourseActionName(step: CourseActionStep, title?: string) {
  if (!title) return courseStepName(step)
  const side = additionalCourseSide(step)
  return side && !title.includes(side) ? `${title} · ${side}` : title
}

export function groupWeekPlanExercises(exercises: readonly PlanExercise[]) {
  const groups: { exercise: PlanExercise; sets: number }[] = []
  for (const exercise of exercises) {
    const previous = groups[groups.length - 1]
    const target = previous?.exercise
    if (target && target.name === exercise.name && target.repsMin === exercise.repsMin
      && target.repsMax === exercise.repsMax && target.weightKg === exercise.weightKg
      && target.restSeconds === exercise.restSeconds && target.progression === exercise.progression) {
      previous.sets += exercise.sets
    } else {
      groups.push({ exercise, sets: exercise.sets })
    }
  }
  return groups
}

interface CourseAction {
  step: CourseActionStep
  target: string
  rest: string
  nextMatch?: number
}

function actionsWithRest(steps: readonly CourseStep[]) {
  const actions: CourseAction[] = []
  const previousByTarget = new Map<string, CourseAction>()
  for (const step of steps) {
    if (isCourseAction(step)) {
      const target = JSON.stringify([step.kind, step.name, step.catalogId, step.side, step.weightKg, courseStepTarget(step)])
      const previous = previousByTarget.get(target)
      if (previous) previous.nextMatch = actions.length
      const action = { step, target, rest: '' }
      actions.push(action)
      previousByTarget.set(target, action)
    } else {
      const previous = actions[actions.length - 1]
      if (previous) previous.rest += `,${step.seconds}`
    }
  }
  return actions
}

function repeatedSets(actions: readonly CourseAction[], start: number, size: number) {
  let sets = 1
  for (let next = start + size; next + size <= actions.length; next += size) {
    for (let offset = 0; offset < size; offset += 1) {
      const first = actions[start + offset]
      const later = actions[next + offset]
      if (first.target !== later.target || (offset < size - 1 && first.rest !== later.rest)) return sets
    }
    sets += 1
    // A single action can have different rests. For a sequence, a different last rest ends the run.
    if (size > 1 && actions[start + size - 1].rest !== actions[next + size - 1].rest) break
  }
  return sets
}

function groupCourseSteps(steps: readonly CourseStep[]) {
  const actions = actionsWithRest(steps)
  const groups: { steps: CourseActionStep[]; sets: number }[] = []
  for (let start = 0; start < actions.length;) {
    let size = 1
    let sets = 1
    for (let next = actions[start].nextMatch; next !== undefined && next + (next - start) <= actions.length; next = actions[next].nextMatch) {
      const candidateSize = next - start
      const count = repeatedSets(actions, start, candidateSize)
      if (count < 2 || candidateSize * count <= size * sets) continue
      size = candidateSize
      sets = count
      if (start + size * sets === actions.length) break
    }
    groups.push({ steps: actions.slice(start, start + size).map(({ step }) => step), sets })
    start += size * sets
  }
  return groups
}

export function groupWeekPlanCourse(course: CoursePlan) {
  return course.sections.map((section) => {
    const groups = groupCourseSteps(section.steps)
    const singleAction = groups.length === 1 && groups[0].steps.length === 1 ? groups[0].steps[0] : undefined
    const suffix = singleAction && section.title.startsWith(singleAction.name) ? section.title.slice(singleAction.name.length).trim() : undefined
    const actionTitle = suffix === '' || (suffix !== undefined && /^[（(]/u.test(suffix)) ? section.title : undefined
    return { section, groups, actionTitle }
  })
}
