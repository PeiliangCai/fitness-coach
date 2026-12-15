import type { AiFailure } from '../../core/aiFeedback'
import { client, newId } from '../../core/client'
import type { AiTier, RecordChange } from '../../core/types'
import { coachConversationKey, resetCacheKey } from '../../storage/training-meal-cache'
import type { NutritionTarget, PlanTemplate } from '../records/types'
import { persistCoachWork, restoreCoachWork, type CoachIntent, type CoachPreferences, type CoachProposal } from './coachTask'
import type { CoachComposerContext } from './coachComposer'
import type { NutritionIntakeForm, NutritionProfileSnapshot } from './nutritionIntake'
import { asksForNewNutritionTarget } from './nutritionIntent'
import type { CoachPlanSource } from './coachPlanImport'
import { readTrainingAbility, trainingAbilityLevels, type TrainingAbility, type TrainingAbilityDraft } from './trainingAbility'

export const coachMessageLimit = 1200
export const coachPlanNotesLimit = 3000

export type CoachStage =
  | 'welcome' | 'open'
  | 'planTopic' | 'planGoal' | 'availability' | 'equipment' | 'planNotes' | 'planAbility' | 'planReady'
  | 'nutritionGoal' | 'mealHabits' | 'nutritionReady'
  | 'chooseWorkout' | 'reviewReady'

export type CoachPreferenceStage = 'planGoal' | 'availability' | 'equipment' | 'planNotes' | 'nutritionGoal' | 'mealHabits'
type CoachKind = CoachIntent | 'chat'

interface HistoryTurn {
  role: 'user' | 'assistant'
  content: string
}

export interface CoachRequestInput extends CoachPreferences {
  history?: HistoryTurn[]
  preferences?: CoachPreferences
  workoutId?: string
  message?: string
  feedback?: string
  draft?: PlanTemplate | NutritionTarget
  sourceTemplate?: PlanTemplate
  trainingAbility?: TrainingAbility
  planRequest?: string
  nutritionProfile?: NutritionProfileSnapshot
  nutritionRequest?: string
}

export interface CoachRequest {
  id: string
  kind: CoachKind
  tier: AiTier
  input: CoachRequestInput
  started?: boolean
  issue?: AiFailure
  previousDraftId?: string
  planIntakeId?: string
  planNotes?: string
  returnStage: CoachStage
}

export interface CoachMessage extends HistoryTurn {
  id: string
  options?: string[]
  request?: CoachRequest
  cost?: number
  tier?: AiTier
  draftId?: string
  revisionDraftId?: string
  order?: number
  replyTo?: string
  localOnly?: boolean
  omitFromHistory?: boolean
  planIntake?: { id: string; field: 'start' | 'request' | 'note' }
}

export interface CoachDraft {
  id: string
  previousDraftId?: string
  intent: CoachIntent
  proposal: CoachProposal
  planAdopted?: boolean
  nutritionAdopted?: boolean
  workoutId?: string
  startDate?: string
  nutritionProfile?: NutritionProfileSnapshot
  source?: CoachPlanSource
  planSavedAsCopy?: boolean
}

export interface CoachNutritionIntake {
  baseline: NutritionProfileSnapshot
  form: NutritionIntakeForm
  content: string
  input: CoachRequestInput
}

interface CoachPlanIntake {
  id?: string
  request?: string
  notes?: string
  ability?: TrainingAbility
  draft?: TrainingAbilityDraft
}

export interface CoachConversation {
  version: 2
  tier: AiTier
  stage: CoachStage
  preferences: CoachPreferences
  trainingAbility?: TrainingAbility
  planIntake?: CoachPlanIntake
  nutritionIntake?: CoachNutritionIntake
  nutritionRequest?: string
  workout?: { id: string; label: string }
  messages: CoachMessage[]
  drafts: CoachDraft[]
  composer: string
  composerDrafts?: Partial<Record<CoachComposerContext, string>>
  askInstead?: boolean
  revision?: { draftId: string; part: 'plan' | 'nutrition' }
  journal?: RecordChange[]
}

export function isLegacyNutritionRequest({ kind, input }: CoachRequest) {
  return (kind === 'nutrition' && !input.draft && input.nutritionProfile === undefined)
    || (kind === 'chat' && Boolean(input.message && asksForNewNutritionTarget(input.message)))
}

export function pendingCoachApproval({ messages }: CoachConversation) {
  return messages.find(({ request }) => request && !request.started && !isLegacyNutritionRequest(request))
}

export function waitingOnNutritionResult({ messages }: CoachConversation, content: string) {
  return messages.some((entry) => {
    const { request } = entry
    return entry.content === content && request?.started && !request.input.draft
      && (request.kind === 'nutrition' || isLegacyNutritionRequest(request))
      && (!request.issue || request.issue.reason === 'checking' || request.issue.reason === 'processing')
  })
}

export const coachPreferences = {
  planGoal: { field: 'goal', label: '训练目标', options: ['增肌', '减脂', '提高力量', '改善体能'] },
  availability: { field: 'availability', label: '训练时间', options: ['每周 2 天', '每周 3 天', '每周 4 天', '每周 5 天'] },
  equipment: { field: 'equipment', label: '可用器械', options: ['健身房器械', '哑铃和弹力带', '只有哑铃', '徒手训练'] },
  planNotes: { field: 'notes', label: '训练补充条件', options: ['暂不补充'] },
  nutritionGoal: { field: 'goal', label: '营养目标', options: ['增肌', '减脂', '维持体重', '支持日常训练'] },
  mealHabits: { field: 'mealHabits', label: '饮食习惯', options: ['三餐自己做', '经常吃外卖', '经常在食堂吃', '暂不补充'] },
} satisfies Record<CoachPreferenceStage, { field: keyof CoachPreferences; label: string; options: string[] }>

export function isPreferenceStage(stage: CoachStage): stage is CoachPreferenceStage {
  return Object.prototype.hasOwnProperty.call(coachPreferences, stage)
}

export function isPlanStage(stage: CoachStage) {
  return stage === 'planTopic' || stage === 'planGoal' || stage === 'availability' || stage === 'equipment'
    || stage === 'planNotes' || stage === 'planAbility' || stage === 'planReady'
}

export function coachPrompt({ stage, preferences, workout, planIntake }: CoachConversation): string {
  switch (stage) {
    case 'welcome': return '你好，我是你的 AI 教练。我们可以一起制定训练计划、复盘训练，或设定每日营养目标。你想从哪里开始？'
    case 'planTopic': return '你想制定训练计划，还是制定每日营养目标？'
    case 'planGoal': return '先聊聊训练目标。你最想在哪方面进步？'
    case 'availability': return `我记下了「${preferences.goal}」。你每周能安排几天训练？也可以加上每次能练多久。`
    case 'equipment': return `训练时间按「${preferences.availability}」来考虑。你平时能用到哪些器械？`
    case 'planNotes': return '还有哪些安排要考虑？可以补充每次的时长、场地限制或不想练的动作。'
    case 'planAbility': return '制定草案前，先确认你现在的训练能力。'
    case 'planReady': return `我会结合你目前的训练能力，按「${preferences.goal}」、「${preferences.availability}」和「${preferences.equipment}」安排草案。${planIntake?.ability ? `已确认「${trainingAbilityLevels[planIntake.ability.level]}」。` : ''}`
    case 'nutritionGoal': return '你希望每日营养目标帮你做到什么？'
    case 'mealHabits': return '你平时怎么吃？可以选一个最常见的情况，也可以说说餐次、常吃的食物和忌口。'
    case 'nutritionReady': return preferences.mealHabits
      ? `我会结合「${preferences.goal}」和「${preferences.mealHabits}」。先确认身高和体重，缺少资料也可以继续。`
      : '先确认身高和体重。缺少资料也可以继续制定每日营养目标。'
    case 'chooseWorkout': return '你想复盘哪次训练？'
    case 'reviewReady': return `选好了「${workout?.label}」。我可以帮你看看完成的组次、间歇和下次训练怎么安排。`
    case 'open': return '你还想了解训练、恢复或饮食的什么问题？'
  }
}

function message(role: CoachMessage['role'], content: string): CoachMessage {
  return { id: newId(), role, content }
}

export function nextPlanStage(preferences: CoachPreferences, confirmedAbility?: TrainingAbility): CoachStage {
  if (!preferences.goal) return 'planGoal'
  if (!preferences.availability) return 'availability'
  if (!preferences.equipment) return 'equipment'
  return readTrainingAbility(confirmedAbility) ? 'planReady' : 'planAbility'
}

export function advanceCoach(
  conversation: CoachConversation, change: Partial<CoachConversation>, userText?: string,
): CoachConversation {
  const next = { ...conversation, ...change, askInstead: false, revision: undefined }
  const turns = userText ? [message('user', userText)] : []
  return { ...next, messages: [...conversation.messages, ...turns, message('assistant', coachPrompt(next))] }
}

export function beginCoachPlan(conversation: CoachConversation, request?: string): CoachConversation {
  const topic = !request && conversation.stage === 'planTopic' ? conversation.planIntake : undefined
  const next = advanceCoach(conversation, {
    stage: nextPlanStage(conversation.preferences), planIntake: { id: topic?.id, request: request ?? topic?.request },
    nutritionIntake: undefined, nutritionRequest: undefined,
    ...(request ? { composer: '' } : {}),
  }, request ?? '制定训练计划')
  return markPlanMessage(next, next.messages.length - 2, request ? 'request' : 'start')
}

export function chooseCoachPlanTopic(conversation: CoachConversation, request: string): CoachConversation {
  const next = advanceCoach(conversation, {
    stage: 'planTopic', composer: '', planIntake: { request }, nutritionIntake: undefined, nutritionRequest: undefined,
  }, request)
  return markPlanMessage(next, next.messages.length - 2, 'request')
}

export function confirmCoachTrainingAbility(conversation: CoachConversation, value: TrainingAbility): CoachConversation {
  const ability = readTrainingAbility(value)
  if (!ability) return conversation
  return advanceCoach(conversation, {
    trainingAbility: ability, planIntake: { ...conversation.planIntake, ability, draft: undefined },
    stage: nextPlanStage(conversation.preferences, ability),
  }, '已确认当前训练能力')
}

function joinPlanNotes(before: string | undefined, after: string) {
  return before ? before + '\n' + after : after
}

function markPlanMessage(conversation: CoachConversation, index: number, field: NonNullable<CoachMessage['planIntake']>['field']) {
  const entry = conversation.messages[index]
  const id = conversation.planIntake?.id ?? entry.id
  const messages = [...conversation.messages]
  messages[index] = { ...entry, planIntake: { id, field } }
  return { ...conversation, planIntake: { ...conversation.planIntake, id }, messages }
}

export function mergeCoachPlanIntake(conversation: CoachConversation, local: CoachConversation['planIntake']) {
  if (!isPlanStage(conversation.stage)) return local
  const start = conversation.messages.filter((entry) => !entry.omitFromHistory && (entry.planIntake
    ? entry.planIntake.field !== 'note' || entry.id === entry.planIntake.id
    : entry.role === 'user' && (entry.content === '制定训练计划' || entry.content === '制定计划'))).at(-1)
  if (!start) return local

  const id = start.planIntake?.id ?? start.id
  const sameRound = !local?.id || local.id === id ? local : undefined
  const entries = conversation.messages.filter((entry) => entry.planIntake?.id === id)
  const request = entries.find((entry) => entry.planIntake?.field === 'request')?.content ?? sameRound?.request
  const notes = entries.filter((entry) => entry.planIntake?.field === 'note').map(({ content }) => content).join('\n')
  return { ...sameRound, id, request, notes: notes || sameRound?.notes }
}

export function addCoachPlanNote(conversation: CoachConversation, content: string): CoachConversation | undefined {
  const notes = joinPlanNotes(conversation.planIntake?.notes, content)
  if (Array.from(joinPlanNotes(conversation.preferences.notes, notes)).length > coachPlanNotesLimit) return
  const next = {
    ...conversation, composer: '', stage: nextPlanStage(conversation.preferences, conversation.planIntake?.ability),
    planIntake: { ...conversation.planIntake, notes },
    messages: [...conversation.messages, message('user', content),
      { ...message('assistant', '已把这条要求记入本次训练计划。'), omitFromHistory: true }],
  }
  return markPlanMessage(next, next.messages.length - 2, 'note')
}

export function restorePlanRequestMessage(conversation: CoachConversation): CoachConversation {
  // Page 19 saved the submitted text in planIntake, but only displayed a preset label in the thread.
  const content = conversation.planIntake?.request
  if (!content || !isPlanStage(conversation.stage)) return conversation
  const id = conversation.planIntake?.id
  if (conversation.messages.some((entry) => entry.planIntake?.id === id && entry.planIntake?.field === 'request')) return conversation
  const existing = conversation.messages.findIndex((entry) => entry.id === id && entry.role === 'user' && entry.content === content)
  if (existing >= 0) return markPlanMessage(conversation, existing, 'request')
  const next = { ...conversation, messages: [...conversation.messages, message('user', content)] }
  return markPlanMessage(next, next.messages.length - 1, 'request')
}

export function reopenCoachPlan(conversation: CoachConversation, request: CoachRequest, reconfirm = false) {
  const ability = reconfirm ? undefined : readTrainingAbility(request.input.trainingAbility)
  const planIntake = { id: request.planIntakeId, request: request.input.planRequest, notes: request.planNotes, ability }
  const next = advanceCoach(conversation, { stage: nextPlanStage(conversation.preferences, ability), planIntake })
  return restorePlanRequestMessage(markPlanMessage(next, next.messages.length - 1, 'start'))
}

export function planRequestFields(conversation: CoachConversation): Pick<CoachRequestInput, 'trainingAbility' | 'planRequest' | 'preferences'> | undefined {
  const ability = readTrainingAbility(conversation.planIntake?.ability)
  if (!ability || nextPlanStage(conversation.preferences, ability) !== 'planReady') return
  const { request, notes } = conversation.planIntake ?? {}
  return {
    trainingAbility: ability, ...(request ? { planRequest: request } : {}),
    ...(notes ? { preferences: { ...conversation.preferences, notes: joinPlanNotes(conversation.preferences.notes, notes) } } : {}),
  }
}

export function rememberPreference(
  conversation: CoachConversation, stage: CoachPreferenceStage, content: string,
): CoachConversation {
  const field = coachPreferences[stage].field
  const value = (stage === 'mealHabits' || stage === 'planNotes') && content === '暂不补充' ? undefined : content
  const preferences = { ...conversation.preferences, [field]: value }
  const next = stage === 'nutritionGoal' ? 'mealHabits'
    : stage === 'mealHabits' ? 'nutritionReady'
      : nextPlanStage(preferences, conversation.planIntake?.ability)
  return advanceCoach(conversation, { preferences, stage: next, composer: '' }, content)
}

function draftSummary(draft: CoachDraft) {
  const { plan } = draft.proposal
  if (!plan) return '每天的热量和营养目标已经整理好。'
  return draft.intent === 'review' ? '复盘建议已整理好。' : '训练草案「' + plan.name + '」已准备好。'
}

function draftHistory(draft: CoachDraft) {
  const { plan, nutrition } = draft.proposal
  const details: string[] = []
  if (plan) {
    details.push(plan.name)
    for (const [index, day] of plan.days.entries()) {
      const exercises = day.exercises.map((e) => `${e.name} ${e.sets}组×${e.repsMin}–${e.repsMax}次 ${e.weightKg}kg 间歇${e.restSeconds}秒`)
      details.push(`第${index + 1}天 ${day.title} ${exercises.join('、')}`)
    }
  }
  if (nutrition) {
    const { kcal, protein, carbs, fat } = nutrition.ranges
    details.push(`营养目标每天 ${kcal.join('–')}千卡；蛋白质${protein.join('–')}克，碳水${carbs.join('–')}克，脂肪${fat.join('–')}克`)
  }
  return details.join('\n')
}

export function coachRequestInput(conversation: CoachConversation, fields: CoachRequestInput): CoachRequestInput {
  const omittedQuestions = new Set(conversation.messages.flatMap(({ omitFromHistory, replyTo }) =>
    omitFromHistory && replyTo ? [replyTo] : []))
  const history = conversation.messages.filter((turn) => !turn.request && !turn.omitFromHistory && !omittedQuestions.has(turn.id))
    .slice(-12).map(({ role, content, draftId }) => {
      const draft = draftId && conversation.drafts.find(({ id }) => id === draftId)
      const text = draft ? draftHistory(draft) + '\n' + content : content
      return { role, content: text.slice(0, coachMessageLimit) }
    })
  const input = { ...fields, preferences: fields.preferences ?? conversation.preferences, history }
  const encoder = new TextEncoder()
  while (history.length && encoder.encode(JSON.stringify(input)).length > coachRequestByteLimit(input)) history.shift()
  return input
}

export function coachRequestByteLimit(input: CoachRequestInput) {
  return input.sourceTemplate ? 980_000 : 62_000
}

export function readCoachReply(value: unknown): { reply: string; options: string[] } | undefined {
  if (!value || typeof value !== 'object') return
  const { reply, options } = value as Partial<{ reply: unknown; options: unknown }>
  if (typeof reply !== 'string' || !reply.trim() || !Array.isArray(options)
    || options.some((option) => typeof option !== 'string')) return
  return { reply: reply.trim(), options: [...new Set(options.map((option) => option.trim()).filter(Boolean))].slice(0, 4) }
}

export function appendCoachRequest(
  conversation: CoachConversation, content: string, kind: CoachKind, input: CoachRequestInput, previousDraftId?: string,
): CoachConversation {
  const id = newId()
  const newPlan = kind === 'plan' && !input.draft && !input.sourceTemplate
  const planNotes = newPlan ? conversation.planIntake?.notes : undefined
  const planIntakeId = newPlan ? conversation.planIntake?.id : undefined
  const request = { id, kind, tier: conversation.tier, input, previousDraftId, planIntakeId, planNotes, returnStage: conversation.stage }
  return {
    ...conversation, composer: '', askInstead: false, revision: undefined,
    ...(newPlan ? { planIntake: undefined } : {}),
    ...(kind === 'nutrition' ? { nutritionIntake: undefined, nutritionRequest: undefined } : {}),
    messages: [...conversation.messages, { id, role: 'user', content, request }],
  }
}

export function replaceCoachMessage(
  conversation: CoachConversation, id: string, replacement: (entry: CoachMessage) => CoachMessage[],
): CoachConversation {
  return { ...conversation, messages: conversation.messages.flatMap((entry) => entry.id === id ? replacement(entry) : [entry]) }
}

export function addCoachReply(
  conversation: CoachConversation, messageId: string, reply: string, tier: AiTier, cost: number, options?: string[],
  revisionDraftId?: string,
): CoachConversation {
  return replaceCoachMessage(conversation, messageId, ({ request: _request, ...question }) => [
    question, {
      id: 'reply-' + question.id, role: 'assistant', content: reply, options, tier, cost,
      replyTo: question.id, order: question.order, revisionDraftId,
    },
  ])
}

export function attachPlanDraft(conversation: CoachConversation, draft: CoachDraft, content: string, reply: string): CoachConversation {
  const question = message('user', content)
  return {
    ...conversation, stage: 'open', askInstead: false, revision: { draftId: draft.id, part: 'plan' },
    planIntake: undefined, nutritionIntake: undefined, nutritionRequest: undefined, composer: '',
    drafts: [...conversation.drafts, draft],
    messages: [...conversation.messages, question,
      { ...message('assistant', reply), draftId: draft.id, replyTo: question.id }],
  }
}

export function addCoachDraft(
  conversation: CoachConversation, messageId: string, request: CoachRequest, draft: CoachDraft, cost?: number,
): CoachConversation {
  return replaceCoachMessage(
    { ...conversation, drafts: [...conversation.drafts.filter(({ id }) => id !== draft.id), draft] },
    messageId, ({ request: _request, ...question }) => [
      question, {
        id: 'reply-' + question.id, role: 'assistant', content: draftSummary(draft), draftId: draft.id,
        tier: request.tier, cost, replyTo: question.id, order: question.order,
      },
    ],
  )
}

export function isClearlyOffTopic(content: string) {
  const concise = content.trim().replace(/[。？?！!]+$/u, '')
  if (/(训练|跑步|健身|运动|饮食|食物|营养|热量|体重|睡眠|锻炼|肌肉|减脂|增肌|训练量|健身房)/u.test(concise)) return false
  return /^(请问|帮我(查一下|看看|写一下|写)?)?\s*((今天|明天|后天)?(的)?天气(怎么样|如何|预报)?|股价|查股票|写代码|写一段代码|翻译这段话)([？?\s]|$)/u.test(concise)
}

export function addScopeReminder(conversation: CoachConversation, content: string): CoachConversation {
  return {
    ...conversation, composer: '',
    messages: [...conversation.messages,
      { ...message('user', content), omitFromHistory: true },
      { ...message('assistant', '我可以聊训练、运动恢复和营养。你最近想改善哪方面？'), omitFromHistory: true }],
  }
}

export function addPlanVersionReply(conversation: CoachConversation, content: string, reply: string, existingId?: string): CoachConversation {
  const answer = { ...message('assistant', reply), omitFromHistory: true }
  const messages = existingId ? conversation.messages.flatMap((entry) => {
    if (entry.id !== existingId) return [entry]
    const { request: _request, localOnly: _localOnly, ...sent } = entry
    return [{ ...sent, omitFromHistory: true }, { ...answer, replyTo: entry.id, order: entry.order }]
  }) : [...conversation.messages, { ...message('user', content), omitFromHistory: true }, answer]
  return {
    ...conversation, composer: '', askInstead: false, revision: undefined, messages,
  }
}

function conversationKey(userId: string) {
  return client.storageKey(resetCacheKey(coachConversationKey(userId), client.state.resetGeneration))
}

export function emptyCoachConversation(goal?: string): CoachConversation {
  const conversation: CoachConversation = {
    version: 2, tier: 'basic', stage: 'welcome', preferences: { goal }, messages: [], drafts: [], composer: '',
  }
  return { ...conversation, messages: [{ id: 'welcome', role: 'assistant', content: coachPrompt(conversation), order: 0 }] }
}

export function restoreCoachConversation(userId: string, goal?: string, storage = globalThis.localStorage): CoachConversation {
  try {
    const raw = storage.getItem(conversationKey(userId))
    if (raw) {
      const saved = JSON.parse(raw) as CoachConversation
      if (saved.version === 2 && Array.isArray(saved.messages) && Array.isArray(saved.drafts) && saved.preferences
        && typeof saved.stage === 'string' && (saved.tier === 'basic' || saved.tier === 'premium')
        && typeof saved.composer === 'string') return saved
    }
  } catch {
    // Any still readable legacy draft can be recovered below.
  }
  const conversation = emptyCoachConversation(goal)
  if (client.state.resetGeneration) return conversation
  const legacy = restoreCoachWork(userId, storage)
  if (!legacy) return conversation
  const { task, proposal, cost, planAdopted, nutritionAdopted } = legacy
  const { workoutId, ...preferences } = task.input
  const request = { id: task.id, kind: task.intent, tier: task.tier, input: task.input, returnStage: 'welcome' } as const
  conversation.preferences = preferences
  conversation.tier = task.tier
  conversation.stage = 'open'
  conversation.messages.push({
    id: task.id, content: task.input.goal || '之前的教练请求', role: 'user',
    request: { ...request, started: true }, localOnly: !proposal || undefined,
  })
  const migrated = proposal
    ? addCoachDraft(conversation, task.id, request, { id: task.id, intent: task.intent, proposal, planAdopted, nutritionAdopted, workoutId }, cost)
    : conversation
  if (persistCoachConversation(userId, migrated, storage)) persistCoachWork(userId, undefined, storage)
  return migrated
}

export function persistCoachConversation(userId: string, conversation: CoachConversation, storage = globalThis.localStorage) {
  try {
    storage.setItem(conversationKey(userId), JSON.stringify(conversation))
    return true
  } catch {
    return false
  }
}
