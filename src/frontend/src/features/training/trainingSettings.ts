export const trainingSettingsId = 'training-settings'
export const defaultExerciseChangeRestSeconds = 120

export interface TrainingSettings {
  exerciseChangeRestSeconds?: number
}

export function validExerciseChangeRestSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
    && Number.isFinite(new Date(Date.now() + value * 1000).getTime())
}

export function exerciseChangeRestSeconds(settings?: TrainingSettings): number {
  const value = settings?.exerciseChangeRestSeconds
  return validExerciseChangeRestSeconds(value) ? value : defaultExerciseChangeRestSeconds
}
