import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ActualSet, WorkoutExercise } from '../src/features/records/types'
import { exerciseResult, setGoal, setIntervalParts, workoutResults } from '../src/features/training/workoutResults'

const actual: ActualSet = { date: '2026-12-02', weightKg: 40, reps: 10 }
const planned: WorkoutExercise = {
  id: 'row', name: '划船', actualSets: [actual],
  planned: { id: 'row', name: '划船', sets: 2, repsMin: 8, repsMax: 12, weightKg: 40, restSeconds: 90, progression: '' },
}
const free: WorkoutExercise = { id: 'squat', name: '深蹲', actualSets: [actual, actual], targetSets: 2 }
const history: WorkoutExercise = { id: 'plank', name: '平板支撑', actualSets: [{ ...actual, manual: true }] }

test('exercise results follow live sets and preserve unfinished goals after ending', () => {
  assert.equal(exerciseResult(planned, false), '进行中')
  assert.equal(exerciseResult(planned, true), '未达目标')
  assert.equal(exerciseResult({ ...planned, actualSets: [] }, true), '未开始')
  assert.equal(exerciseResult({ ...planned, actualSets: [] }, false, planned.id), '进行中')
  assert.equal(exerciseResult(free, false), '已完成')
  assert.equal(exerciseResult(free, false, free.id), '进行中')
})

test('only explicit group targets contribute to the completion overview', () => {
  assert.equal(setGoal(planned), 2)
  assert.equal(setGoal(free), 2)
  assert.equal(setGoal(history), undefined)
  assert.equal(setGoal({ ...history, targetSets: 0 }), undefined)
  assert.equal(exerciseResult(history, true), '已记录')
  assert.deepEqual(workoutResults([history]), { recordedExercises: 1, goalCount: 0, reachedGoals: 0 })
  assert.deepEqual(workoutResults([planned, free, history]), { recordedExercises: 3, goalCount: 2, reachedGoals: 1 })
})

test('a measured zero interval and long intervals have compact units', () => {
  assert.deepEqual(setIntervalParts(0), ['0秒'])
  assert.deepEqual(setIntervalParts(26), ['26秒'])
  assert.deepEqual(setIntervalParts(109), ['1分', '49秒'])
  assert.deepEqual(setIntervalParts(3600), ['1小时'])
  assert.deepEqual(setIntervalParts(360_304), ['100小时', '5分', '4秒'])
})
