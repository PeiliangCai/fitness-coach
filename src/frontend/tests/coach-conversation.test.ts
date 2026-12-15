import assert from 'node:assert/strict'
import test from 'node:test'
import { resetCoachConversation } from '../src/core/training-meal-reset'
import { coachComposerContext, restoreCoachComposer, writeCoachComposer } from '../src/features/coach/coachComposer'
import {
  addCoachDraft, addCoachPlanNote, addCoachReply, addPlanVersionReply, appendCoachRequest, beginCoachPlan, chooseCoachPlanTopic, coachRequestInput,
  confirmCoachTrainingAbility, emptyCoachConversation, mergeCoachPlanIntake, nextPlanStage, persistCoachConversation, planRequestFields, rememberPreference,
  replaceCoachMessage, restoreCoachConversation, restorePlanRequestMessage,
  type CoachRequest,
} from '../src/features/coach/coachConversation'
import { coachChanges, mergeCoachRecords, withMessageOrder, type CoachRecord } from '../src/features/coach/coachRecords'
import { persistCoachWork } from '../src/features/coach/coachTask'
import { asksForNewTrainingPlan, asksForUnspecifiedPlan } from '../src/features/coach/planIntent'
import { readTrainingAbility } from '../src/features/coach/trainingAbility'
import type { NutritionTarget } from '../src/features/records/types'

class MemoryStorage implements Storage {
  readonly data = new Map<string, string>()
  get length() { return this.data.size }
  getItem(key: string) { return this.data.get(key) ?? null }
  setItem(key: string, value: string) { this.data.set(key, value) }
  removeItem(key: string) { this.data.delete(key) }
  key(index: number) { return [...this.data.keys()][index] ?? null }
  clear() { this.data.clear() }
}

const nutrition: NutritionTarget = {
  ranges: { kcal: [2100, 2300], protein: [100, 125], carbs: [220, 260], fat: [45, 60] },
  explanation: '按训练和日常活动安排。',
}

test('免费训练引导立即记住用户选择，草案、开放提问及调整携带近期上下文', () => {
  const first = emptyCoachConversation()
  const goal = rememberPreference(first, 'planGoal', '提升卧推力量')
  assert.equal(goal.stage, 'availability')
  const days = rememberPreference(goal, 'availability', '每周 3 天，每次 40 分钟')
  assert.equal(days.stage, 'equipment')
  const beforeAbility = rememberPreference(days, 'equipment', '只有哑铃')
  assert.equal(beforeAbility.stage, 'planAbility')
  assert.equal(planRequestFields(beforeAbility), undefined)
  const ready = withMessageOrder(confirmCoachTrainingAbility(beforeAbility, { level: 'beginner' }))
  assert.equal(ready.stage, 'planReady')
  assert.deepEqual(planRequestFields(ready), { trainingAbility: { level: 'beginner' } })
  assert.ok(ready.messages.every(({ request }) => !request))

  const question = '如果星期三加班怎么调整？'
  const input = coachRequestInput(ready, { message: question })
  assert.deepEqual(input.preferences, {
    goal: '提升卧推力量', availability: '每周 3 天，每次 40 分钟', equipment: '只有哑铃',
  })
  assert.ok(input.history?.some(({ role, content }) => role === 'user' && content === '只有哑铃'))
  const asking = appendCoachRequest(ready, question, 'chat', input)
  const messageId = asking.messages.at(-1)!.id
  const replied = addCoachReply(asking, messageId, '将当天训练顺延到周四。', 'basic', 0.004, ['周四只有半小时'])
  const followUp = coachRequestInput(replied, { message: '如果周四也只有半小时？' })
  assert.deepEqual(followUp.history?.slice(-2), [
    { role: 'user', content: question }, { role: 'assistant', content: '将当天训练顺延到周四。' },
  ])
  const revised = coachRequestInput(replied, { feedback: '训练日的目标多一些碳水', draft: nutrition })
  assert.deepEqual(revised.draft, nutrition)
  assert.deepEqual(revised.preferences, followUp.preferences)
})

test('计划原话和确认后的能力随账户同步，未确认的能力草稿留在本机', () => {
  const initial = emptyCoachConversation()
  const base = { ...initial, preferences: { goal: '增肌', availability: '每周 3 天', equipment: '健身房器械', strength: '旧卧推记忆' } }
  const request = '给我做一份每周三练的训练计划，避开周二'
  const performance = '卧推 40 公斤，每组 8 次，做 3 组，休息 90 秒。'
  const draft = { ...beginCoachPlan(base, request), planIntake: { request, draft: { level: 'regular' as const, recentPerformance: performance } } }
  assert.equal(draft.stage, 'planAbility')
  assert.equal(planRequestFields(draft), undefined)
  const started = coachChanges(base, withMessageOrder(draft), 'A', 1)
  assert.equal(draft.messages.at(-2)?.content, request)
  assert.match(JSON.stringify(started), /避开周二/u)
  assert.doesNotMatch(JSON.stringify(started), /40 公斤/u)
  assert.doesNotMatch(JSON.stringify(started.find(({ id }) => id.startsWith('settings-'))), /planIntake/u)
  const storage = new MemoryStorage()
  assert.equal(persistCoachConversation('user-a', draft, storage), true)
  assert.deepEqual(restoreCoachConversation('user-a', undefined, storage).planIntake, draft.planIntake)
  assert.equal(restoreCoachConversation('user-b', undefined, storage).planIntake, undefined)

  const confirmed = withMessageOrder(confirmCoachTrainingAbility(draft, { level: 'regular', recentPerformance: performance }))
  const fields = planRequestFields(confirmed)!
  assert.deepEqual(fields, { planRequest: request, trainingAbility: { level: 'regular', recentPerformance: performance } })
  const raw = coachChanges(initial, confirmed, 'A', 1)
  assert.ok(raw.some(({ id, data }) => id === 'training-ability' && (data as CoachRecord).type === 'trainingAbility'))
  assert.doesNotMatch(JSON.stringify(raw.find(({ id }) => id.startsWith('settings-'))), /planIntake/u)

  const ready = appendCoachRequest(confirmed, '生成训练草案', 'plan', coachRequestInput(confirmed, fields))
  assert.equal(planRequestFields(ready), undefined)
  assert.deepEqual(ready.messages.at(-1)?.request?.input.trainingAbility, fields.trainingAbility)
  assert.deepEqual(coachChanges(confirmed, ready, 'A', 2), [])
  const deviceB = mergeCoachRecords(initial, raw.map(({ id, data }) => ({ id, data: data as CoachRecord })), [])
  assert.deepEqual(deviceB.trainingAbility, fields.trainingAbility)
  assert.equal(deviceB.planIntake, undefined)
  assert.equal(planRequestFields(deviceB), undefined)
  assert.equal(nextPlanStage(deviceB.preferences), 'planAbility')
  assert.equal(beginCoachPlan(deviceB).stage, 'planAbility')
  const differentSettings = { ...deviceB, preferences: { ...deviceB.preferences, equipment: '只有哑铃' } }
  const remoteChanges = coachChanges(deviceB, differentSettings, 'B', 2)
  const merged = mergeCoachRecords(initial, [...raw, ...remoteChanges].map(({ id, data }) => ({ id, data: data as CoachRecord })), [])
  assert.deepEqual(merged.trainingAbility, fields.trainingAbility)
  assert.equal(merged.preferences.equipment, '只有哑铃')
})

test('初学者无需实绩，有基础时可描述自重动作，停练者可主动重新评估', () => {
  assert.deepEqual(readTrainingAbility({ level: 'beginner' }), { level: 'beginner' })
  assert.equal(readTrainingAbility({ level: 'regular' }), undefined)
  assert.equal(readTrainingAbility({ level: 'regular', recentPerformance: '\n' }), undefined)
  assert.deepEqual(readTrainingAbility({ level: 'regular', recentPerformance: '  目前能完成靠墙俯卧撑  ' }),
    { level: 'regular', recentPerformance: '目前能完成靠墙俯卧撑' })
  assert.equal(readTrainingAbility({ level: 'regular', needsReassessment: true }), undefined)
  assert.equal(readTrainingAbility({ level: 'returning', recentPerformance: '靠墙俯卧撑', needsReassessment: true }), undefined)
  assert.deepEqual(readTrainingAbility({ level: 'returning', needsReassessment: true }), { level: 'returning', needsReassessment: true })
  for (const level of ['regular', 'returning'] as const) {
    for (const recentPerformance of ['不 知 道！', '有基础', '……', '没有可参考的近期表现。', 'Ｎ／Ａ']) {
      assert.equal(readTrainingAbility({ level, recentPerformance }), undefined, recentPerformance)
    }
    const recentPerformance = '不知道重量，但能完成三组俯卧撑。'
    assert.deepEqual(readTrainingAbility({ level, recentPerformance }), { level, recentPerformance })
  }
})

test('自由聊天识别新草案请求，并允许训练咨询、营养和已有计划调整', () => {
  for (const content of [
    '给我制定一个每周三天的训练计划', '想要一套力量训练的新方案', '定制一个健身计划', '能帮我安排下周力量训练吗？',
    '我想知道怎么制定，请你帮我设计一份健身计划', '重新做一个训练计划，替换现有计划',
    'Can you write me a three-day workout plan?', '安排训练',
  ]) assert.equal(asksForNewTrainingPlan(content), true, content)
  for (const content of [
    '卧推肩膀不舒服怎么调整动作？', '怎样制定一套新的训练计划？', '给我看看这份训练计划',
    '帮我安排一份增肌饮食计划', '帮我做一个训练日的减脂营养安排', '把原来的计划调整成每周两次',
    '重新安排现有的训练计划', '不用给我做训练计划', '我暂时不需要生成训练计划', 'How do I write a lifting routine?',
  ]) assert.equal(asksForNewTrainingPlan(content), false, content)
})

test('免费澄清无领域新计划，当即显示原话并在选择领域时只出现一次', () => {
  for (const text of ['帮我做个计划', '给我设定一个方案。', '给我一个计划', 'Can you make me a plan?']) {
    assert.equal(asksForUnspecifiedPlan(text), true, text)
  }
  for (const text of ['怎么做一个计划？', '帮我修改计划', '我暂时不需要生成计划',
    '帮我制定一个增肌饮食计划', '帮我生成一个健身方案', 'Could you revise my plan?']) {
    assert.equal(asksForUnspecifiedPlan(text), false, text)
  }
  const request = '麻烦你帮我做个计划吗？'
  const initial = emptyCoachConversation()
  const next = withMessageOrder(chooseCoachPlanTopic({ ...initial, composer: request }, request))
  assert.equal(next.stage, 'planTopic')
  assert.equal(next.composer, '')
  assert.equal(next.planIntake?.request, request)
  assert.match(next.messages.at(-1)!.content, /训练计划.*营养目标/u)
  assert.ok(next.messages.every(({ request }) => !request))
  assert.match(JSON.stringify(coachChanges(initial, next, 'A', 1)), /麻烦你/u)
  const plan = beginCoachPlan(next)
  assert.equal(plan.planIntake?.request, request)
  assert.equal(plan.messages.filter(({ content }) => content === request).length, 1)
})

test('本轮补充逐条显示，积累在最终计划请求中，并保留原始换行', () => {
  const request = '帮我制定哑铃训练计划。'
  const base = { ...emptyCoachConversation(), preferences: { goal: '增肌', equipment: '哑铃', availability: '每周两天', notes: '长期条件' } }
  const ready = confirmCoachTrainingAbility(beginCoachPlan(base, request), { level: 'beginner' })
  const first = '能不能多练肩？\n每次最多 35 分钟。'
  const second = '周二和周六训练。'
  const planned = addCoachPlanNote(addCoachPlanNote(ready, first)!, second)!
  assert.equal(planned.stage, 'planReady')
  assert.equal(planned.messages.at(-2)?.content, second)
  assert.equal(planned.messages.filter(({ content }) => content === first).length, 1)
  assert.equal(planned.composer, '')
  assert.equal(planned.preferences.notes, '长期条件')
  assert.equal(addCoachPlanNote(planned, '字'.repeat(3000)), undefined)
  const fields = planRequestFields(planned)!
  const input = coachRequestInput(planned, fields)
  const generating = appendCoachRequest(planned, '生成训练草案', 'plan', input)
  assert.equal(input.planRequest, request)
  assert.equal(input.preferences?.notes, ['长期条件', first, second].join('\n'))
  assert.equal(generating.messages.at(-1)?.request?.planNotes, [first, second].join('\n'))
  assert.equal(generating.messages.filter(({ content }) => content === request).length, 1)
  assert.equal(beginCoachPlan(planned).planIntake?.notes, undefined)
})

test('恢复旧页只保存在本机计划条件中的已发送原话，已有的消息只显示一次', () => {
  const request = '给我一个力量训练计划，周一无法训练。'
  const current = beginCoachPlan(emptyCoachConversation(), request)
  const legacy = { ...current, planIntake: { request }, messages: current.messages.map((entry) => entry.content === request
    ? { ...entry, planIntake: undefined, content: '制定训练计划' } : entry) }
  const restored = restorePlanRequestMessage(legacy)
  assert.equal(restored.planIntake?.request, request)
  assert.equal(restored.messages.at(-1)?.content, request)
  assert.equal(restorePlanRequestMessage(restored), restored)
  assert.equal(restorePlanRequestMessage(current), current)
})

test('同批消息在另一设备恢复原话与补充，旧端改条件保留本轮，旧端开始新轮则不沿用', () => {
  const initial = emptyCoachConversation()
  const base = { ...initial, preferences: { goal: '增肌', equipment: '哑铃', availability: '每周 2 天' } }
  const request = '给我一个训练计划。'
  const a = addCoachPlanNote(confirmCoachTrainingAbility(beginCoachPlan(base, request), { level: 'beginner' }), '周五没有空。')!
  const records = coachChanges(initial, withMessageOrder(a), 'A', 1)
    .map(({ id, data }) => ({ id, data: data as CoachRecord }))
  const deviceB = mergeCoachRecords(initial, records, [])
  const oldDevicePreference = { ...deviceB, preferences: { ...deviceB.preferences, availability: '每周 3 天' } }
  const bounced = mergeCoachRecords(initial, records, coachChanges(deviceB, oldDevicePreference, 'old', 2))
  const planIntake = mergeCoachPlanIntake(bounced, undefined)
  assert.equal(planIntake?.request, request)
  assert.equal(planIntake?.notes, '周五没有空。')
  assert.equal(planIntake?.ability, undefined)
  const confirmed = confirmCoachTrainingAbility({ ...bounced, planIntake }, { level: 'beginner' })
  assert.equal(planRequestFields(confirmed)?.preferences?.notes, '周五没有空。')
  assert.equal(planRequestFields(confirmed)?.preferences?.availability, '每周 3 天')
  const legacyNext = {
    ...bounced, stage: 'planAbility' as const,
    messages: [...bounced.messages, { id: 'old-new-round', role: 'user' as const, content: '制定训练计划' }],
  }
  assert.deepEqual(mergeCoachPlanIntake(legacyNext, confirmed.planIntake), { id: 'old-new-round', request: undefined, notes: undefined })
})

test('训练重置保留已发送的文字，清掉旧轮次和已知草案引用', () => {
  const first = beginCoachPlan(emptyCoachConversation(), '帮我安排一个训练计划。')
  const old = addCoachPlanNote(first, '避开周二。')!
  const cleaned = resetCoachConversation(old)
  assert.equal(cleaned.planIntake, undefined)
  assert.equal(cleaned.messages.find(({ content }) => content === '避开周二。')?.omitFromHistory, true)
  assert.equal(mergeCoachPlanIntake({ ...cleaned, stage: 'planAbility' }, undefined), undefined)
  const newPlan = beginCoachPlan(cleaned, '做一份新的训练计划。')
  assert.equal(mergeCoachPlanIntake(newPlan, undefined)?.request, '做一份新的训练计划。')
  assert.equal(mergeCoachPlanIntake(newPlan, undefined)?.notes, undefined)
})

test('旧的版本请求通过本地预览继续，保留已显示的原话和消息位置', () => {
  const content = '还是采用第一版的计划吧'
  const current = appendCoachRequest(emptyCoachConversation(), content, 'chat', { message: content })
  const entry = current.messages.at(-1)!
  const resolved = addPlanVersionReply(current, content, '已启用这一版。', entry.id)
  assert.equal(resolved.messages.filter((item) => item.content === content).length, 1)
  assert.equal(resolved.messages.at(-2)?.request, undefined)
  assert.equal(resolved.messages.at(-1)?.replyTo, entry.id)
})

test('账户同步保留独立消息和草案，输入框和未确认请求只保留在当前设备', () => {
  const initial = emptyCoachConversation()
  const preference = withMessageOrder(rememberPreference(initial, 'planGoal', '增肌'))
  const composing = { ...preference, composer: '这是还没发送的原始文字' }
  const waiting = appendCoachRequest(preference, '还没有确认发送的问题', 'chat',
    coachRequestInput(preference, { message: '还没有确认发送的问题' }))
  const changesA = coachChanges(initial, withMessageOrder(waiting), 'A', 1)
  assert.equal(changesA.length, 3)
  assert.equal(coachChanges(preference, composing, 'A', 1).length, 0)
  assert.doesNotMatch(JSON.stringify(changesA), /未发送|没有确认发送|composer|revision/)
  const messageId = waiting.messages.at(-1)!.id
  const approved = withMessageOrder(replaceCoachMessage(waiting, messageId, (entry) => [
    { ...entry, request: { ...entry.request!, started: true } },
  ]))
  const changesB = coachChanges(waiting, approved, 'B', 2)
  assert.ok(changesB.some(({ id }) => id === 'message-' + messageId))
  const draftRequest = appendCoachRequest(approved, '生成营养目标', 'nutrition', coachRequestInput(approved, {}))
  const task = draftRequest.messages.at(-1)!.request as CoachRequest
  const withDraft = withMessageOrder(addCoachDraft(draftRequest, task.id, task, {
    id: task.id, intent: 'nutrition', proposal: { evidence: [], nutrition },
  }, 0.03))
  const changesC = coachChanges(approved, withDraft, 'B', 3)
  const records = [...changesA, ...changesB, ...changesC].map(({ id, data }) => ({ id, data: data as CoachRecord }))
  const newDevice = mergeCoachRecords(initial, records, [])
  assert.equal(newDevice.messages.filter(({ id }) => id === messageId).length, 1)
  assert.equal(newDevice.messages.find(({ id }) => id === messageId)?.request?.id, messageId)
  assert.equal(newDevice.composer, '')
  assert.equal(newDevice.preferences.goal, '增肌')
  assert.deepEqual(newDevice.drafts[0].proposal.nutrition, nutrition)
})

test('刷新还原手填及确认卡，旧版草案按原账号迁移', () => {
  const storage = new MemoryStorage()
  assert.equal(persistCoachWork('old-account', {
    task: { id: 'old-task', intent: 'nutrition', tier: 'premium', input: { goal: '提高力量' } },
    proposal: { evidence: [], nutrition }, cost: 0.03, nutritionAdopted: true,
  }, storage), true)
  const past = restoreCoachConversation('old-account', undefined, storage)
  assert.equal(past.drafts[0].id, 'old-task')
  assert.equal(past.drafts[0].nutritionAdopted, true)
  assert.equal(past.tier, 'premium')
  const input = coachRequestInput(past, { message: '怎么调整到每周两天？' })
  const pending = appendCoachRequest(past, '怎么调整到每周两天？', 'chat', input)
  assert.equal(persistCoachConversation('old-account', { ...pending, composer: '草稿原文\n还没发' }, storage), true)
  const restored = restoreCoachConversation('old-account', undefined, storage)
  assert.equal(restored.composer, '草稿原文\n还没发')
  assert.deepEqual(restored.messages.at(-1)?.request?.input, input)
  assert.equal(restoreCoachConversation('new-account', undefined, storage).messages.length, 1)
})

test('通用提问、训练目标、营养目标和各份草案的未发送文字独立保存', () => {
  const initial = emptyCoachConversation()
  const question = '肩部练完不舒服，明天要调整吗？'
  const asking = writeCoachComposer(initial, question)
  const plan = beginCoachPlan(asking)
  assert.equal(coachComposerContext(plan), 'planGoal')
  assert.equal(plan.composerDrafts?.[coachComposerContext(plan)], undefined)

  const goal = writeCoachComposer(plan, '提高卧推力量')
  const nutrition = { ...goal, stage: 'nutritionGoal' as const }
  assert.equal(nutrition.composerDrafts?.[coachComposerContext(nutrition)], undefined)
  const firstRevision = { ...nutrition, revision: { part: 'plan' as const, draftId: 'a' } }
  const adjusting = writeCoachComposer(firstRevision, '把深蹲改为两组')
  const secondRevision = { ...adjusting, revision: { part: 'plan' as const, draftId: 'b' } }
  assert.equal(secondRevision.composerDrafts?.[coachComposerContext(secondRevision)], undefined)
  const restored = { ...adjusting, stage: 'open' as const, revision: undefined }
  assert.equal(restored.composerDrafts?.[coachComposerContext(restored)], question)

  const asked = writeCoachComposer(restored, '')
  assert.deepEqual(asked.composerDrafts, { planGoal: '提高卧推力量', 'revision:plan:a': '把深蹲改为两组' })
  assert.deepEqual(coachChanges(initial, asking, 'test-device', 1), [])
  assert.doesNotMatch(JSON.stringify(coachChanges(initial, withMessageOrder(asked), 'test-device', 1)), /提高卧推力量|把深蹲改为两组/u)

  const storage = new MemoryStorage()
  assert.equal(persistCoachConversation('account-a', restored, storage), true)
  assert.deepEqual(restoreCoachConversation('account-a', undefined, storage).composerDrafts, restored.composerDrafts)
  assert.equal(restoreCoachConversation('account-b', undefined, storage).composerDrafts, undefined)
  assert.equal(resetCoachConversation(restored).composerDrafts, undefined)
})

test('旧版共享输入回到提问语境，避免误作训练目标', () => {
  const goal = beginCoachPlan(emptyCoachConversation())
  const restored = restoreCoachComposer({ ...goal, composer: '训练间歇应该延长吗？' })
  assert.equal(restored.composerDrafts?.question, '训练间歇应该延长吗？')
  assert.equal(restored.composerDrafts?.planGoal, undefined)
  assert.equal(restored.composer, '')
})
