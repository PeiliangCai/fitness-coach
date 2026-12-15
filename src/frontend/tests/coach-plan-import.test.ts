import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import {
  appendCoachRequest, attachPlanDraft, coachRequestInput, emptyCoachConversation, type CoachDraft,
} from '../src/features/coach/coachConversation'
import { importedPlanBaseline, importedPlanChanges, importedPlanUpdate } from '../src/features/coach/coachPlanImport'
import { coachChanges, mergeCoachRecords, withMessageOrder } from '../src/features/coach/coachRecords'
import { identifyPlanShare, planEditTextAlongsideCode } from '../src/features/coach/planShareCode'
import { planDayAt, planRoundAt } from '../src/features/plans/planSchedule'
import type { Plan, PlanTemplate, Workout } from '../src/features/records/types'

const shareCode = '7Q4PJ8TW9K'
const clipboardExamples = [
  { input: '7q4pj8tw9k', result: { code: shareCode } },
  { input: '修身录训练分享码： ７Ｑ４ＰＪ８ＴＷ９Ｋ', result: { code: shareCode } },
  { input: '分享码是 abcdEFGHJK', result: { code: 'ABCDEFGHJK' } },
  { input: '训练搭档\n分享码【7Q4PJ8TW9K】\n 7Q4PJ8TW9K', result: { code: shareCode } },
  { input: '训练分享码 7Q4PJ8TW9K，另一个训练分享码 ABCDEFGHJK', result: { ambiguous: true } },
  { input: 'we strengthen every day', result: {} },
  { input: '修身录训练计划文案：we strengthen every day', result: {} },
  { input: '修身录 邮件 7Q4PJ8TW9K@example.org', result: {} },
  { input: '修身录 https://example.org/?code=7Q4PJ8TW9K', result: {} },
  { input: '修身录 example.org/?code=7Q4PJ8TW9K', result: {} },
  { input: '分享码 ABCDEFGHJK0', result: {} },
  { input: '分享码 7Q4PJ8TW9K_', result: {} },
  { input: '分享码 ABCDEFGOH1', result: {} },
] as const

test('剪贴板只识别真实分享码格式，忽略普通英文、邮箱、网址和长令牌', () => {
  for (const { input, result } of clipboardExamples) assert.deepEqual(identifyPlanShare(input), result, input)
  assert.deepEqual(identifyPlanShare('分享码 ' + ' '.repeat(4096) + shareCode), {})
  assert.equal(identifyPlanShare('请修改计划 7q4pj8tw9k，卧推改成 45 公斤', true).code, shareCode)
  assert.equal(planEditTextAlongsideCode('请修改计划 7q4pj8tw9k，卧推改成 45 公斤', shareCode), '请修改计划 ,卧推改成 45 公斤')
  assert.equal(planEditTextAlongsideCode('修身录训练计划分享码 7q4pj8tw9k', shareCode), '')
  assert.equal(planEditTextAlongsideCode('训练分享码 7q4pj8tw9k，今天练完肩后很累，明天还练吗？', shareCode), '')
  assert.match(planEditTextAlongsideCode('训练分享码 7q4pj8tw9k，请调整手臂训练', shareCode), /请调整手臂训练/u)
})

test('网页与两个原生识别器使用相同的候选范围和上下文', () => {
  const pattern = '(?:^|[^A-Za-z0-9_-])([2-9A-HJ-NP-Za-hj-np-z]{10})(?=$|[^A-Za-z0-9_-])'
  const context = '修身录|训练搭档|分享码|计划码|训练码|训练计划|健身计划'
  for (const file of [
    '../android/app/src/main/java/app/fitnesscoach/mobile/planclipboard/FitnessPlanClipboardPlugin.java',
    '../ios/App/App/PlanClipboard/FitnessPlanClipboardPlugin.swift',
  ]) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8')
    assert.ok(source.includes(pattern))
    assert.ok(source.includes(context))
  }
})

const courseDay: PlanTemplate['days'][number] = {
  type: 'train', title: '下肢训练', exercises: [], course: { sections: [{
    id: 'warmup', title: '暖身训练', steps: [
      { id: 'hold', name: '单腿保持', side: 'left', kind: 'duration', seconds: 30, weightKg: 10 },
      { id: 'rest', kind: 'rest', seconds: 45 },
      { id: 'lift', name: '深蹲', kind: 'reps', reps: 12, weightKg: 20 },
    ],
  }] },
}
const upperDay: PlanTemplate['days'][number] = {
  type: 'train', title: '卧推', exercises: [{
    id: 'bench', name: '卧推', sets: 3, repsMin: 8, repsMax: 10, weightKg: 40, restSeconds: 90, progression: '',
  }],
}
const restDay: PlanTemplate['days'][number] = { type: 'rest', title: '休息', exercises: [] }
const template: PlanTemplate = { name: '三日循环', days: [courseDay, upperDay, restDay], repeatCount: 6 }
const plan: Plan = { ...template, startDate: '2026-12-03', scheduledDate: '2026-12-11', cursor: 7, active: true }
const source = { kind: 'personal', planId: 'personal-plan', importedDraftId: 'source' } as const

function savedWorkout(cursor: number, status: Workout['status']): { id: string; data: Workout } {
  return {
    id: 'record-' + cursor, data: {
      planId: source.planId, planCursor: cursor, date: '2026-12-11', title: '原课次快照', status, exercises: [],
    },
  }
}

test('导入本身只同步教练草案和对话，发起调整时携带完整课程', () => {
  const initial = emptyCoachConversation()
  const draft: CoachDraft = { id: 'source', intent: 'plan', source, proposal: { plan: template, evidence: [] } }
  const next = withMessageOrder(attachPlanDraft(initial, draft, '导入这份计划', '已导入'))
  const changes = coachChanges(initial, next, 'device', 123)
  assert.ok(changes.length > 0)
  assert.ok(changes.every(({ kind }) => kind === 'coach'))
  const restored = mergeCoachRecords(initial, [], changes)
  assert.deepEqual(restored.drafts[0].proposal.plan, template)
  assert.deepEqual(restored.drafts[0].source, source)
  assert.deepEqual(next.revision, { draftId: 'source', part: 'plan' })
  const input = coachRequestInput(next, { sourceTemplate: template, feedback: '把第一天的休息缩短 15 秒' })
  const pending = appendCoachRequest(next, input.feedback!, 'plan', input, draft.id).messages.at(-1)?.request
  assert.deepEqual(pending?.input.sourceTemplate, template)
  assert.equal(pending?.previousDraftId, 'source')
  assert.equal(pending?.input.draft, undefined)
  assert.equal(pending?.input.trainingAbility, undefined)
})

test('本人计划原位更新保留原游标和后续循环，已练过的轮次使用保存的记录', () => {
  const revised = structuredClone(template)
  const step = revised.days[0].course!.sections[0].steps[0]
  if (step.kind !== 'duration') assert.fail()
  step.weightKg = 12.5
  const workouts = [savedWorkout(6, 'complete'), savedWorkout(7, 'complete')]
  const update = importedPlanUpdate(source.planId, plan, template, revised, workouts, '2026-12-11', 'revision')
  assert.ok('next' in update)
  assert.equal(update.next.startDate, plan.startDate)
  assert.equal(update.next.scheduledDate, '2026-12-12')
  assert.equal(update.next.cursor, 8)
  assert.equal(update.next.active, true)
  assert.equal(planRoundAt(update.next, 9), 4)
  assert.deepEqual(planDayAt(update.next, 9), revised.days[0])
  assert.deepEqual(plan.days[0], courseDay)
  assert.equal(workouts[0].data.title, '原课次快照')
  assert.deepEqual(importedPlanChanges(template, { ...revised, repeatCount: 7 }),
    ['循环轮数 6 → 7', '单腿保持重量 10 kg → 12.5 kg'])
})

test('保护当前训练、已用轮次、同轮日序与异设备已编辑的原计划', () => {
  const revised = { ...template, days: [courseDay, restDay, upperDay] }
  const check = (current: Plan | undefined, changed = revised, workouts: ReturnType<typeof savedWorkout>[] = []) =>
    importedPlanUpdate(source.planId, current, template, changed, workouts, '2026-12-11', 'revision')
  assert.match((check(plan, revised, [savedWorkout(7, 'inProgress')]) as { blocked: string }).blocked, /本次训练进行中/)
  assert.match((check(plan, { ...revised, days: [courseDay, restDay] }) as { blocked: string }).blocked, /每轮天数/)
  assert.match((check(plan, { ...revised, repeatCount: 2 }) as { blocked: string }).blocked, /轮数/)
  assert.match((check(plan, { ...revised, days: [restDay, courseDay, upperDay] }) as { blocked: string }).blocked, /日|轮/)
  const renamed = check(plan, { ...revised, days: [upperDay, { ...courseDay, title: '换位时一并重命名' }, restDay] })
  assert.ok('blocked' in renamed && /顺序/.test(renamed.blocked))
  assert.match((check({ ...plan, name: '另一个设备修改过的计划' }) as { blocked: string }).blocked, /其他修改/)
  assert.match((check(undefined) as { blocked: string }).blocked, /已删除/)
  assert.ok('next' in check({ ...plan, cursor: 9, active: false }))
})

test('同一条修订链已采纳后的新草案基于已保存版本', () => {
  const updatedTemplate = { ...template, repeatCount: 7 }
  const imported: CoachDraft = { id: 'source', intent: 'plan', source, proposal: { plan: template, evidence: [] } }
  const adopted: CoachDraft = {
    id: 'applied', previousDraftId: 'source', intent: 'plan', source, proposal: { plan: updatedTemplate, evidence: [] },
  }
  const drafts = new Map([['source', imported], ['applied', adopted]])
  assert.deepEqual(importedPlanBaseline(source, { ...plan, appliedCoachTaskId: 'applied' }, drafts), updatedTemplate)
  assert.deepEqual(importedPlanBaseline(source, { ...plan, appliedCoachTaskId: 'unrelated' }, drafts), template)
})
