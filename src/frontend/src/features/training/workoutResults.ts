import type { WorkoutExercise } from '../records/types'

export function setGoal(exercise: WorkoutExercise) {
  const goal = exercise.planned?.sets ?? exercise.targetSets
  return goal !== undefined && Number.isInteger(goal) && goal > 0 ? goal : undefined
}

export function exerciseResult(exercise: WorkoutExercise, finished: boolean, activeExerciseId?: string) {
  const recorded = exercise.actualSets.length
  const goal = setGoal(exercise)
  if (!finished && exercise.id === activeExerciseId) return '进行中'
  if (goal !== undefined && recorded >= goal) return '已完成'
  if (!recorded) return '未开始'
  if (goal === undefined) return '已记录'
  return finished ? '未达目标' : '进行中'
}

export function workoutResults(exercises: readonly WorkoutExercise[]) {
  let recordedExercises = 0
  let goalCount = 0
  let reachedGoals = 0
  for (const exercise of exercises) {
    const recorded = exercise.actualSets.length
    if (recorded) recordedExercises += 1
    const goal = setGoal(exercise)
    if (goal === undefined) continue
    goalCount += 1
    if (recorded >= goal) reachedGoals += 1
  }
  return { recordedExercises, goalCount, reachedGoals }
}

export function setIntervalParts(seconds: number, minuteUnit: '分' | '分钟' = '分') {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  const remainingSeconds = seconds % 60
  const parts: string[] = []
  if (hours) parts.push(`${hours}小时`)
  if (minutes) parts.push(`${minutes}${minuteUnit}`)
  if (remainingSeconds || !parts.length) parts.push(`${remainingSeconds}秒`)
  return parts
}
