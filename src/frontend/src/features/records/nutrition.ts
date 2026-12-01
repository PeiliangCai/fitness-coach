import type { MealRanges } from '../../core/types'

export const nutrientLabels = [
  { key: 'kcal', label: '热量', unit: '千卡' },
  { key: 'protein', label: '蛋白质', unit: '克' },
  { key: 'carbs', label: '碳水', unit: '克' },
  { key: 'fat', label: '脂肪', unit: '克' },
] as const

export function isMealRanges(value: unknown): value is MealRanges {
  if (!value || typeof value !== 'object') return false
  return nutrientLabels.every(({ key }) => {
    const range = (value as Record<string, unknown>)[key]
    return Array.isArray(range) && range.length === 2
      && range.every((number) => typeof number === 'number' && Number.isFinite(number) && number >= 0)
      && range[0] <= range[1]
  })
}

export function formatRange(range: [number, number]): string {
  const [low, high] = range.map((value) => Math.round(value * 10) / 10)
  return low === high ? String(low) : `${low}–${high}`
}

export function addRanges(values: MealRanges[]): MealRanges {
  const sum: MealRanges = { kcal: [0, 0], protein: [0, 0], carbs: [0, 0], fat: [0, 0] }
  for (const ranges of values) {
    for (const { key } of nutrientLabels) {
      sum[key][0] += ranges[key][0]
      sum[key][1] += ranges[key][1]
    }
  }
  return sum
}
