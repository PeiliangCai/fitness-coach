export const mealTypes = [
  { value: 'breakfast', label: '早餐' },
  { value: 'lunch', label: '午餐' },
  { value: 'dinner', label: '晚餐' },
  { value: 'snack', label: '加餐' },
] as const

export function mealLabel(type: string): string {
  return mealTypes.find(({ value }) => value === type)?.label ?? type
}
