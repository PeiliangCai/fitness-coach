export const trainingAbilityLevels = {
  beginner: '刚开始训练',
  regular: '有训练基础，近期在练',
  returning: '停练后开始恢复',
} as const

export type TrainingAbilityLevel = keyof typeof trainingAbilityLevels

export interface TrainingAbility {
  level: TrainingAbilityLevel
  recentPerformance?: string
  needsReassessment?: true
}

export interface TrainingAbilityDraft {
  level?: TrainingAbilityLevel
  recentPerformance?: string
  needsReassessment?: boolean
}

export const recentPerformanceLimit = 1200
export const reassessmentLabel = '目前没有可参考的近期表现，先重新评估'

const performancePlaceholders = new Set([
  '暂不补充', '无', '没有', '略', '跳过', '不清楚', '不确定', '不知道', '不记得', '没有记录', '不知道重量',
  '有基础', '我有基础', '有训练基础', '有一定基础', '有训练经验', '已有训练经验', '规律训练', '一直在规律训练',
  '正在恢复训练', '恢复训练', '随便', '等等', '就这样', '不方便说',
  'na', 'none', 'unknown', 'notsure', 'dontknow', 'regular', 'experienced', 'returning',
])
const noCurrentPerformance = /^(?:(?:没有|暂无|没有可用的|无可用的).{0,18}(?:近期(?:表现|记录|基线|数据)|可参考的(?:表现|记录|数据|基线))|(?:没有|暂无)(?:可参考的|可用的)?(?:训练)?基线|(?:no recent (?:baseline|training|performance)|nothing recent to use))$/iu

export function readTrainingAbility(value: unknown): TrainingAbility | undefined {
  if (!value || typeof value !== 'object') return
  const { level, recentPerformance, needsReassessment } = value as Partial<Record<keyof TrainingAbility, unknown>>
  if (level !== 'beginner' && level !== 'regular' && level !== 'returning') return
  if (recentPerformance !== undefined && typeof recentPerformance !== 'string') return
  const performance = recentPerformance?.trim()
  if (performance && Array.from(performance).length > recentPerformanceLimit) return
  if (needsReassessment !== undefined) {
    if (needsReassessment === true && level === 'returning' && !performance) return { level, needsReassessment }
    return
  }
  if (level !== 'beginner') {
    const text = performance?.normalize('NFKC').replace(/^[ 。.!?]+|[ 。.!?]+$/gu, '')
    const word = text?.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
    if (!text || !word || performancePlaceholders.has(word) || noCurrentPerformance.test(text)) return
  }
  return { level, ...(performance ? { recentPerformance: performance } : {}) }
}

export function describeTrainingAbility({ level, recentPerformance, needsReassessment }: TrainingAbility) {
  const detail = needsReassessment ? reassessmentLabel : recentPerformance
  return detail ? `${trainingAbilityLevels[level]} · ${detail}` : trainingAbilityLevels[level]
}
