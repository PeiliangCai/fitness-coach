import type { courseSteps } from './courseWorkout'

type ProgramStep = ReturnType<typeof courseSteps>[number]

export const visibleCourseSteps = 4

export function courseProgramStart(stepCount: number, currentIndex: number) {
  return Math.max(0, Math.min(currentIndex - 1, stepCount - visibleCourseSteps))
}

export function courseProgramSections(program: readonly ProgramStep[]) {
  const sections: { sectionIndex: number; title: string; steps: ProgramStep[] }[] = []
  for (const step of program) {
    const previous = sections.at(-1)
    if (previous?.sectionIndex === step.sectionIndex) previous.steps.push(step)
    else sections.push({ sectionIndex: step.sectionIndex, title: step.section.title, steps: [step] })
  }
  return sections
}
