import type { CourseActionStep, CoursePlan, CourseSection, CourseSide, CourseStep } from '../../core/types'

export const courseSideLabels = { left: '左侧', right: '右侧', both: '双侧' } satisfies Record<CourseSide, string>
const nameSideMarkers = { left: /左/u, right: /右/u, both: /双侧|两侧|左右/u } satisfies Record<CourseSide, RegExp>

export function isCourseAction(step: CourseStep): step is CourseActionStep {
  return step.kind !== 'rest'
}

export function courseActionCount(course: CoursePlan) {
  return course.sections.reduce((count, section) => count + section.steps.filter(isCourseAction).length, 0)
}

export function courseStepTarget(step: CourseStep) {
  if (step.kind === 'reps') return `${step.reps} 次`
  if (step.kind === 'open') return '自由完成'
  return `${step.seconds} 秒`
}

export function additionalCourseSide(step: CourseActionStep) {
  if (step.side && !nameSideMarkers[step.side].test(step.name)) return courseSideLabels[step.side]
}

export function courseStepName(step: CourseStep) {
  if (!isCourseAction(step)) return '休息'
  const side = additionalCourseSide(step)
  return side ? `${step.name} · ${side}` : step.name
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function textValue(value: unknown) {
  if (typeof value !== 'string') return
  const text = value.trim()
  if (text && [...text].length <= 300) return text
}

function positiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function parseCourseStep(value: unknown): CourseStep | undefined {
  const step = objectValue(value)
  if (!step) return
  const { kind, reps, seconds, weightKg } = step
  const id = textValue(step.id)
  if (!id || (kind !== 'reps' && 'reps' in step) || (kind !== 'duration' && kind !== 'rest' && 'seconds' in step)) return

  if (kind === 'rest') {
    if ('name' in step || 'catalogId' in step || 'side' in step || 'weightKg' in step) return
    if (positiveInteger(seconds)) return { id, kind, seconds }
    return
  }

  const name = textValue(step.name)
  const catalogId = textValue(step.catalogId)
  const side: CourseSide | undefined = step.side === 'left' || step.side === 'right' || step.side === 'both' ? step.side : undefined
  if (!name || ('catalogId' in step && !catalogId)) return
  if ('side' in step && !side) return
  if ('weightKg' in step && weightKg !== null
    && (typeof weightKg !== 'number' || !Number.isFinite(weightKg) || weightKg < 0)) return
  const action = {
    id, name,
    ...(catalogId ? { catalogId } : {}),
    ...(side ? { side } : {}),
    ...(typeof weightKg === 'number' || weightKg === null ? { weightKg } : {}),
  }

  if (kind === 'reps' && positiveInteger(reps)) return { ...action, kind, reps }
  if (kind === 'duration' && positiveInteger(seconds)) return { ...action, kind, seconds }
  if (kind === 'open') return { ...action, kind }
}

export function parseCoursePlan(value: unknown): CoursePlan | undefined {
  const course = objectValue(value)
  if (!course || !Array.isArray(course.sections)) return
  const sections: CourseSection[] = []
  const sectionIds = new Set<string>()
  const stepIds = new Set<string>()
  for (const value of course.sections) {
    const section = objectValue(value)
    if (!section || !Array.isArray(section.steps)) return
    const id = textValue(section.id)
    const title = textValue(section.title)
    if (!id || !title || sectionIds.has(id)) return
    sectionIds.add(id)
    const steps: CourseStep[] = []
    for (const entry of section.steps) {
      const step = parseCourseStep(entry)
      if (!step || stepIds.has(step.id)) return
      stepIds.add(step.id)
      steps.push(step)
    }
    sections.push({ id, title, steps })
  }
  const result = { sections }
  if (courseActionCount(result)) return result
}
