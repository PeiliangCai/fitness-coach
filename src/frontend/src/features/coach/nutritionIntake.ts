import type { RecordChange, RecordEnvelope } from '../../core/types'
import { availableMeasurementId } from '../records/measurements'
import { profileId, type Measurement, type Profile } from '../records/types'

export const nutritionActivity = {
  inactive: '日常活动较少，主要是日常起居',
  lowActive: '有部分走动或轻度活动',
  active: '多数天有较多走动或中等活动',
  veryActive: '日常体力活动很多',
} as const
export const nutritionEquationSex = { female: '女性', male: '男性' } as const

export interface NutritionProfileSnapshot {
  heightCm?: number
  weightKg?: number
  weightDate?: string
  weightSource?: 'recorded' | 'reported'
  ageYears?: number
  activity?: keyof typeof nutritionActivity
  equationSex?: keyof typeof nutritionEquationSex
}

export interface NutritionIntakeForm {
  heightCm: string
  weightKg: string
  weightDate: string
  ageYears: string
  activity: '' | keyof typeof nutritionActivity
  equationSex: '' | keyof typeof nutritionEquationSex
  editing: boolean
  save: boolean
}

export const nutritionBounds = {
  heightCm: { min: 80, max: 260 },
  weightKg: { min: 25, max: 500 },
  ageYears: { min: 18, max: 120 },
}

type NumericField = keyof typeof nutritionBounds

function validNumber(value: unknown, field: NumericField): value is number {
  const { min, max } = nutritionBounds[field]
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

function validDate(value: unknown, today: string): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value > today) return false
  const date = new Date(value)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export function savedNutritionProfile(profile: Profile | undefined, measurements: readonly RecordEnvelope<Measurement>[], today: string): NutritionProfileSnapshot {
  const heightCm = profile?.heightCm
  const latest = measurements.filter(({ data, deleted }) => !deleted && validDate(data.date, today) && validNumber(data.weightKg, 'weightKg'))
    .sort((a, b) => b.data.date.localeCompare(a.data.date) || b.version - a.version || b.id.localeCompare(a.id))[0]?.data
  return {
    ...(validNumber(heightCm, 'heightCm') ? { heightCm } : {}),
    ...(latest ? { weightKg: latest.weightKg, weightDate: latest.date, weightSource: 'recorded' } : {}),
  }
}

export function nutritionForm(profile: NutritionProfileSnapshot, today: string): NutritionIntakeForm {
  const { heightCm, weightKg, weightDate, ageYears, activity, equationSex } = profile
  return {
    heightCm: heightCm === undefined ? '' : String(heightCm),
    weightKg: weightKg === undefined ? '' : String(weightKg),
    weightDate: weightDate ?? today,
    ageYears: ageYears === undefined ? '' : String(ageYears),
    activity: activity ?? '',
    equationSex: equationSex ?? '',
    editing: heightCm === undefined || weightKg === undefined,
    save: false,
  }
}

export function newNutritionProfile(form: NutritionIntakeForm, baseline: NutritionProfileSnapshot, today: string):
  { profile: NutritionProfileSnapshot } | { field: NumericField | 'weightDate'; message: string } {
  const { activity, equationSex, weightDate } = form
  const heightCm = form.heightCm ? Number(form.heightCm) : undefined
  const weightKg = form.weightKg ? Number(form.weightKg) : undefined
  const ageYears = form.ageYears ? Number(form.ageYears) : undefined
  if (heightCm !== undefined && !validNumber(heightCm, 'heightCm')) return { field: 'heightCm', message: '请输入 80–260 厘米的身高。' }
  if (weightKg !== undefined && !validNumber(weightKg, 'weightKg')) return { field: 'weightKg', message: '请输入 25–500 公斤的体重。' }
  if (weightKg !== undefined && !validDate(weightDate, today)) return { field: 'weightDate', message: '请选择有效的测量日期，日期须在今天或更早。' }
  if (ageYears !== undefined && (!Number.isInteger(ageYears) || !validNumber(ageYears, 'ageYears'))) {
    return { field: 'ageYears', message: '请输入 18–120 岁的整数年龄。' }
  }
  const sameWeight = weightKg === baseline.weightKg && weightDate === baseline.weightDate
  return { profile: {
    ...(heightCm !== undefined ? { heightCm } : {}),
    ...(weightKg !== undefined ? { weightKg, weightDate, weightSource: sameWeight && baseline.weightSource === 'recorded' ? 'recorded' : 'reported' } : {}),
    ...(ageYears !== undefined ? { ageYears } : {}),
    ...(activity ? { activity } : {}),
    ...(equationSex ? { equationSex } : {}),
  } }
}

export function changesToSave(
  selected: NutritionProfileSnapshot, profile: Profile | undefined, measurements: readonly RecordEnvelope<Measurement>[],
): { changes: RecordChange[]; weightConflict: boolean } {
  const changes: RecordChange[] = []
  if (selected.heightCm !== undefined && selected.heightCm !== profile?.heightCm) {
    const data: Profile = { ...profile, heightCm: selected.heightCm }
    changes.push({ kind: 'profile', id: profileId, data })
  }
  const { weightKg, weightDate, weightSource } = selected
  if (weightSource !== 'reported' || weightKg === undefined || !weightDate) return { changes, weightConflict: false }
  const sameDay = measurements.filter(({ data, deleted }) => !deleted && data.date === weightDate)
  if (sameDay.length) return { changes, weightConflict: !sameDay.some(({ data }) => data.weightKg === weightKg) }
  const id = availableMeasurementId(weightDate, measurements)
  changes.push({ kind: 'measurement', id, data: { date: weightDate, weightKg } satisfies Measurement })
  return { changes, weightConflict: false }
}

export function nutritionProfileSummary(body: NutritionProfileSnapshot): string[] {
  return [
    ...(body.heightCm !== undefined ? [`身高 ${body.heightCm} 厘米`] : []),
    ...(body.weightKg !== undefined ? [`体重 ${body.weightKg} 公斤（${body.weightDate}，${body.weightSource === 'recorded' ? '体测记录' : '本次填写'}）`] : []),
    ...(body.ageYears !== undefined ? [`${body.ageYears} 岁`] : []),
    ...(body.activity ? [nutritionActivity[body.activity]] : []),
    ...(body.equationSex ? [`公式采用${nutritionEquationSex[body.equationSex]}方程`] : []),
  ]
}
