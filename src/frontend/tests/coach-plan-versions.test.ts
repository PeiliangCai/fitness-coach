import assert from 'node:assert/strict'
import test from 'node:test'
import type { CoachDraft } from '../src/features/coach/coachConversation'
import { findPlanVersion, requestedPlanVersion } from '../src/features/coach/planVersions'

const first: CoachDraft = { id: 'first', intent: 'plan', proposal: { plan: { name: '第一次', days: [] }, evidence: [] }, planAdopted: true }
const second: CoachDraft = { ...first, id: 'second', previousDraftId: first.id, planAdopted: false }
const nutrition: CoachDraft = { id: 'nutrition', intent: 'nutrition', proposal: { evidence: [] } }
const other: CoachDraft = { ...first, id: 'other', planAdopted: false }
const branch: CoachDraft = { ...second, id: 'branch' }

test('只识别明确采用历史版本的要求', () => {
  for (const [text, value] of [
    ['还是采用第一版的计划吧', 1], ['我还是采用最初的训练计划吧。', 1], ['就用第２版草案', 2],
    ['请采用上一版', 'previous'], ['换回第十二版方案', 12], ['选用首版', 1],
  ] as const) assert.equal(requestedPlanVersion(text), value, text)
  for (const text of ['第一版怎么安排的？', '不要采用第一版', '采用第一版加一组卧推', '把第一版调整成每周两练', '采用第0版']) {
    assert.equal(requestedPlanVersion(text), undefined, text)
  }
})

test('以原草案链定位版本，忽略营养草案，保留已采纳状态', () => {
  assert.equal(findPlanVersion([second, nutrition, first], 1).draft, first)
  assert.equal(findPlanVersion([first, nutrition, second], 2).draft, second)
  assert.equal(findPlanVersion([first, second, other], 'previous', second.id).draft, first)
  assert.equal(findPlanVersion([first, second, other], 1, second.id).draft, first)
  assert.equal(findPlanVersion([first, second, other], 2, first.id).draft, second)
  assert.deepEqual(findPlanVersion([nutrition], 1).choices, [])
})

test('分支和独立计划未被指明时给出可核对的候选', () => {
  const independent = findPlanVersion([first, second, other], 1)
  assert.equal(independent.draft, undefined)
  assert.equal(independent.ambiguous, true)
  assert.deepEqual(new Set(independent.choices), new Set([first, other]))
  const ambiguous = findPlanVersion([first, second, branch], 2)
  assert.equal(ambiguous.draft, undefined)
  assert.deepEqual(new Set(ambiguous.choices), new Set([second, branch]))
  assert.equal(findPlanVersion([first, second, branch], 2, branch.id).draft, branch)
  assert.equal(findPlanVersion([second], 1).draft, undefined)
  assert.equal(findPlanVersion([first, second], 3).draft, undefined)
})
