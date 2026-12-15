import assert from 'node:assert/strict'
import test from 'node:test'
import { changesToSave } from '../src/features/coach/nutritionIntake'
import {
  availableMeasurementId, chronologicalMeasurements, latestWeight, measurementDateLabel, recentWeightTrend, type MeasurementRecord,
} from '../src/features/records/measurements'

const today = '2026-12-03'
function weight(date: string, weightKg: number, id = 'weight-' + date): MeasurementRecord {
  return { kind: 'measurement', id, version: 1, deleted: false, data: { date, weightKg } }
}

test('身体记录排序和当前读数接受更正日期，并跳过缺失或无效的值', () => {
  const valid = weight('2026-11-30', 70.2)
  const records = chronologicalMeasurements([
    weight('2026-12-04', 64), weight('2026-12-03', NaN), weight('2026-11-31', 68),
    weight(undefined!, 71), valid, { ...weight('2026-12-02', 69), deleted: true },
  ])
  assert.equal(latestWeight(records, today), valid.data)
  assert.deepEqual(new Set(records.slice(-2).map(({ id }) => id)), new Set(['weight-2026-11-31', 'weight-undefined']))
  assert.equal(measurementDateLabel('2026-11-31'), '日期待补充')
  assert.match(measurementDateLabel(valid.data.date), /2026年.*11月30日/)
})

test('体重趋势只用不同日期的有效数据，按时间间距绘制，相同体重居中', () => {
  const records = chronologicalMeasurements([
    weight('2026-12-03', 71), weight('2026-12-02', 71), weight('2026-11-30', 71), weight('2026-11-20', 71),
  ])
  assert.equal(recentWeightTrend(records.slice(0, 1), today), undefined)
  assert.equal(recentWeightTrend([records[0], weight(today, 69, 'duplicate')], today), undefined)
  assert.equal(recentWeightTrend(records.slice(0, 2), today)?.points.length, 2)
  const trend = recentWeightTrend(records, today)
  assert.equal(trend?.first.date, '2026-11-20')
  assert.equal(trend?.last.date, today)
  assert.deepEqual(trend?.points.map(({ y }) => y), [46, 46, 46, 46])
  assert.ok(trend && trend.points[1].x - trend.points[0].x > trend.points[3].x - trend.points[2].x)
})

test('补记已更正记录的原日期可复用日期规则而不会改写原记录', () => {
  const moved = weight('2026-11-29', 72, 'weight-' + today)
  const newId = availableMeasurementId(today, [moved])
  assert.notEqual(newId, moved.id)
  assert.deepEqual(changesToSave({ weightKg: 73, weightDate: today, weightSource: 'reported' }, undefined, [moved]), {
    changes: [{ kind: 'measurement', id: newId, data: { date: today, weightKg: 73 } }], weightConflict: false,
  })
})
