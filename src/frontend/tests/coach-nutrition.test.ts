import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { RecordEnvelope } from '../src/core/types'
import { appendCoachRequest, emptyCoachConversation, pendingCoachApproval, replaceCoachMessage, waitingOnNutritionResult } from '../src/features/coach/coachConversation'
import { readProposal } from '../src/features/coach/coachTask'
import { changesToSave, newNutritionProfile, nutritionForm, savedNutritionProfile } from '../src/features/coach/nutritionIntake'
import { asksForNewNutritionTarget } from '../src/features/coach/nutritionIntent'
import type { Measurement } from '../src/features/records/types'

const today = '2026-12-02'

function measurement(id: string, date: string, weightKg: number, overrides?: Partial<RecordEnvelope<Measurement>>): RecordEnvelope<Measurement> {
  return { id, kind: 'measurement', data: { date, weightKg }, deleted: false, version: 1, ...overrides }
}

test('营养资料使用最近有效的同账号体测，并保留测量日期', () => {
  const records = [
    measurement('future', '2026-12-04', 80), measurement('invalid-date', '2026-11-31', 74),
    measurement('deleted', '2026-11-29', 70, { deleted: true }), measurement('invalid-weight', '2026-11-29', -70),
    measurement('recent', '2026-11-25', 72), measurement('older', '2026-11-14', 71),
  ]
  const baseline = savedNutritionProfile({ heightCm: 171 }, records, today)
  assert.deepEqual(baseline, { heightCm: 171, weightKg: 72, weightDate: '2026-11-25', weightSource: 'recorded' })
  const form = nutritionForm(baseline, today)
  assert.equal(form.save, false)
  assert.deepEqual(newNutritionProfile(form, baseline, today), { profile: baseline })
  assert.deepEqual(newNutritionProfile({ ...form, weightKg: '', heightCm: '' }, baseline, today), { profile: {} })
})

test('主动保存复用当天身体记录的规则，保留旧读数和备注并避免重复写入', () => {
  const earlier = measurement('prior', '2026-11-25', 72, { data: { date: '2026-11-25', weightKg: 72, note: '运动后' } })
  const profile = { nickname: '验收用户', heightCm: 171, aiConsent: true }
  const selected = { heightCm: 175, weightKg: 74, weightDate: earlier.data.date, weightSource: 'reported', ageYears: 31 } as const
  assert.deepEqual(changesToSave(selected, profile, [earlier]), {
    changes: [{ kind: 'profile', id: 'main', data: { ...profile, heightCm: 175 } }], weightConflict: true,
  })
  const current = { ...selected, weightDate: today }
  const saved = changesToSave(current, profile, [earlier])
  assert.deepEqual(saved.changes[1], { kind: 'measurement', id: 'weight-' + today, data: { date: today, weightKg: 74 } })
  assert.deepEqual(changesToSave(current, { ...profile, heightCm: 175 }, [earlier, measurement('weight-' + today, today, 74)]), {
    changes: [], weightConflict: false,
  })
})

test('明确的个性化营养目标走资料确认，原目标查询和营养常识继续对话', () => {
  for (const request of ['请为我制定每日营养目标', '我每天应该吃多少热量', '请帮我制定餐食。', '安排一份餐食方案',
    'Can you set a personal calorie target for me?']) {
    assert.equal(asksForNewNutritionTarget(request), true, request)
  }
  for (const question of ['如何制定每日营养目标？', '请帮我看一下上次的营养目标', '我暂时不需要定一个营养目标', '鸡蛋含多少蛋白质？',
    '帮我记录餐食', '请帮我看看上次的餐食', '如何制定餐食计划？']) {
    assert.equal(asksForNewNutritionTarget(question), false, question)
  }
})

test('旧版未发送的营养请求可保留，审批面向本次新生成', () => {
  const legacy = appendCoachRequest(emptyCoachConversation(), '生成营养目标', 'nutrition', {})
  const old = legacy.messages.at(-1)
  assert.equal(pendingCoachApproval(legacy), undefined)

  const current = appendCoachRequest(legacy, '生成营养目标', 'nutrition', { nutritionProfile: {} })
  assert.equal(pendingCoachApproval(current), current.messages.at(-1))
  assert.notEqual(pendingCoachApproval(current)?.id, old?.id)
  assert.equal(current.messages[1], old)
})

test('原营养请求处理和核账期间仍需查询原结果，已离线的旧请求可独立保留', () => {
  const content = '请帮我制定餐食。'
  const conversation = appendCoachRequest(emptyCoachConversation(), content, 'chat', { message: content })
  const original = conversation.messages[1]
  for (const reason of ['offline', 'processing', 'checking'] as const) {
    const current = replaceCoachMessage(conversation, original.id, (entry) =>
      entry.request ? [{ ...entry, request: { ...entry.request, started: true, issue: { reason } } }] : [entry])
    assert.equal(waitingOnNutritionResult(current, content), reason !== 'offline')
    assert.equal(waitingOnNutritionResult(current, '请制定一份不同的营养方案。'), false)
  }
})

test('营养草案支持旧解释，并完整保留现行分段内容', () => {
  const legacy = { ranges: { kcal: [1600, 3000], protein: [55, 160], carbs: [180, 490], fat: [35, 120] }, explanation: '长期说明。\n第二段说明。' }
  assert.deepEqual(readProposal('nutrition', legacy)?.nutrition, legacy)
  const current = { ...legacy, summary: '按规律吃饭开始。', basis: ['依据现有记录。'], adjustment: '复核平均体重。', energyEstimate: 'reference' }
  assert.deepEqual(readProposal('nutrition', current)?.nutrition, current)
})
