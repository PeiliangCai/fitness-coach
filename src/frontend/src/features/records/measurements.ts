import type { RecordEnvelope } from '../../core/types'
import type { Measurement } from './types'

export type MeasurementRecord = RecordEnvelope<Measurement>

export function positiveMeasurement(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

function dateTime(date: unknown): number | undefined {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return
  const time = Date.parse(date)
  if (Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date) return time
}

export function validMeasurementDate(date: string, today: string): boolean {
  return date <= today && dateTime(date) !== undefined
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' })

export function measurementDateLabel(date: string): string {
  const time = dateTime(date)
  return time === undefined ? '日期待补充' : dateFormat.format(time)
}

export function chronologicalMeasurements(records: readonly MeasurementRecord[]): MeasurementRecord[] {
  return records.filter(({ deleted }) => !deleted).sort((a, b) => {
    const dateA = dateTime(a.data.date) ?? -Infinity
    const dateB = dateTime(b.data.date) ?? -Infinity
    return dateB - dateA || b.version - a.version || b.id.localeCompare(a.id)
  })
}

export function latestWeight(records: readonly MeasurementRecord[], today: string): Measurement | undefined {
  return records.find(({ data }) => validMeasurementDate(data.date, today) && positiveMeasurement(data.weightKg))?.data
}

export function availableMeasurementId(date: string, records: readonly MeasurementRecord[]): string {
  const base = 'weight-' + date
  const inUse = new Set(records.filter(({ deleted }) => !deleted).map(({ id }) => id))
  let id = base
  let suffix = 1
  while (inUse.has(id)) id = base + '-' + ++suffix
  return id
}

export function recentWeightTrend(records: readonly MeasurementRecord[], today: string) {
  const days = new Set<string>()
  const recent = []
  for (const { data: { date, weightKg } } of records) {
    const time = dateTime(date)
    if (time === undefined || date > today || days.has(date) || !positiveMeasurement(weightKg)) continue
    recent.push({ date, weightKg, time })
    days.add(date)
    if (recent.length === 8) break
  }
  if (recent.length < 2) return
  recent.reverse()
  const first = recent[0]
  const last = recent[recent.length - 1]
  const values = recent.map(({ weightKg }) => weightKg)
  const minimum = Math.min(...values)
  const range = Math.max(...values) - minimum
  const scale = Math.max(range, 1)
  const padding = (1 - range / scale) / 2
  const points = recent.map(({ time, weightKg }) => ({
    x: 10 + 280 * (time - first.time) / (last.time - first.time),
    y: 82 - 72 * (padding + (weightKg - minimum) / scale),
  }))
  return { first, last, points }
}
