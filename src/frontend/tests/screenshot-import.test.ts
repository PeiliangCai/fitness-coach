import { deepEqual, equal, ok } from 'node:assert/strict'
import { test } from 'node:test'
import { asksToImportPlanScreenshot } from '../src/features/coach/planIntent'
import { decodeImportDraft, importDraftSteps, toImportedPlan } from '../src/features/plans/screenshot/importDraft'
import { mergeScreenshotTiles, type OcrTile } from '../src/features/plans/screenshot/screenshotOcr'

test('tile overlap drops duplicate lines and preserves repeated steps and left-to-right values', () => {
  const box = (text: string, left: number, top: number, width = 100) => ({ text, left, top, right: left + width, bottom: top + 22 })
  const tiles: OcrTile[] = [
    { top: 90, bottom: 260, lines: [box('扶墙臀部拉伸', 3, 129), box('30 秒', 260, 132), box('深蹲', 3, 213), box('8 次', 260, 214)] },
    { top: 0, bottom: 150, lines: [box('扶墙臀部拉', 3, 130), box('深蹲', 3, 24), box('8 次', 260, 26), box('30 秒', 260, 132)] },
  ]
  equal(mergeScreenshotTiles(tiles), '深蹲  8 次\n扶墙臀部拉伸  30 秒\n深蹲  8 次')
})

test('plan conversion requires missing course goals and preserves open actions, sides, sets and explicit pauses', () => {
  let ids = 0
  const draft = decodeImportDraft({ name: '课程', repeatCount: 2, days: [{ type: 'train', title: '下肢', sections: [
    { title: '训练', steps: [
      { kind: 'reps', name: '深蹲', target: 8, sets: 2, weightKg: 5 },
      { kind: 'rest' },
      { kind: 'open', name: '脉冲深蹲' },
      { kind: 'unknown', name: '左侧平板支撑', side: 'left' },
    ] },
  ] }, { type: 'rest', title: '休息', sections: [] }] }, () => `step-${++ids}`)
  ok(draft)
  equal(toImportedPlan(draft), undefined)
  const steps = importDraftSteps(draft)
  steps[1]!.target = 20
  steps[3]!.kind = 'duration'
  steps[3]!.target = 30
  const plan = toImportedPlan(draft)
  ok(plan)
  deepEqual(plan.days[0]!.course!.sections[0]!.steps.map(({ id: _id, ...step }) => step), [
    { kind: 'reps', name: '深蹲', reps: 8, weightKg: 5 },
    { kind: 'reps', name: '深蹲', reps: 8, weightKg: 5 },
    { kind: 'rest', seconds: 20 },
    { kind: 'open', name: '脉冲深蹲' },
    { kind: 'duration', name: '左侧平板支撑', seconds: 30, side: 'left' },
  ])
  equal(plan.days[1]!.type, 'rest')
  equal(plan.repeatCount, 2)
})

test('coach routes explicit screenshot import without sending ordinary image questions', () => {
  equal(asksToImportPlanScreenshot('帮我把截图导入训练计划'), true)
  equal(asksToImportPlanScreenshot('帮我把这张图片导入训练计划'), true)
  equal(asksToImportPlanScreenshot('Please import my workout screenshot'), true)
  equal(asksToImportPlanScreenshot('可以看看这张训练截图吗'), false)
  equal(asksToImportPlanScreenshot('不要导入这张长图'), false)
})
