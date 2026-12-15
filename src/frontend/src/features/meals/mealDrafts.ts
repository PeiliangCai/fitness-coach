import { client } from '../../core/client'
import type { MealDetailAnswer, MealInput, MealRow } from '../../core/types'
import { mealDraftPrefix, resetCacheKey } from '../../storage/training-meal-cache'
import { collectMealDetails } from './mealReview'

export interface MealEditorContents {
  input: MealInput
  details?: MealDetailAnswer[]
}

export interface MealEditorDraft extends MealEditorContents {
  id: string
  existing: boolean
  draftId?: string
  baseRevision?: number
  baseline?: MealEditorContents
  reviewing?: boolean
  reviewedRows?: MealRow[]
}

function storageKey(member: string, key: string) {
  return client.storageKey(resetCacheKey(mealDraftPrefix(member) + key, client.state.resetGeneration))
}

function load<T>(member: string, key: string, storage: Storage): T | undefined {
  try {
    const text = storage.getItem(storageKey(member, key))
    return text ? JSON.parse(text) as T : undefined
  } catch {
    return undefined
  }
}

function save(member: string, key: string, value: object | undefined, storage: Storage) {
  try {
    const name = storageKey(member, key)
    if (value === undefined) storage.removeItem(name)
    else storage.setItem(name, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

export function loadMealDraft(member: string, storage = globalThis.localStorage) {
  const draft = load<MealEditorDraft>(member, 'editor', storage)
  if (draft?.id && typeof draft.existing === 'boolean' && validInput(draft.input)) {
    if (typeof draft.draftId !== 'string' || !draft.draftId) delete draft.draftId
    if (!Array.isArray(draft.reviewedRows) || !draft.reviewedRows.every(validRow)) delete draft.reviewedRows
    draft.details = cleanDetails(draft.details)
    if (draft.baseline && validInput(draft.baseline.input)) draft.baseline.details = cleanDetails(draft.baseline.details)
    else delete draft.baseline
    return draft
  }
}

function validInput(input: MealInput | undefined): input is MealInput {
  return typeof input?.date === 'string' && typeof input.mealType === 'string' && Array.isArray(input.rows) && input.rows.every(validRow)
}

function cleanDetails(details: MealDetailAnswer[] | undefined) {
  return Array.isArray(details) ? details.filter((item) => item && Number.isInteger(item.rowIndex) && item.rowIndex >= 0
    && ['portion', 'ingredients', 'preparation'].includes(item.kind) && typeof item.answer === 'string') : undefined
}

function validRow(row: MealRow): boolean {
  return row && [row.food, row.amount, row.note].every((value) => typeof value === 'string')
}

export function hasMealRowContent({ food, amount, note }: MealRow) {
  return Boolean(food.trim() || amount.trim() || note.trim())
}

export function mealContentsChanged(draft: MealEditorContents, baseline: MealEditorContents) {
  if (draft.input.date !== baseline.input.date || draft.input.mealType !== baseline.input.mealType) return true
  const rows = draft.input.rows.filter(hasMealRowContent)
  const original = baseline.input.rows.filter(hasMealRowContent)
  if (rows.length !== original.length || rows.some(({ food, amount, note }, index) => {
    const row = original[index]
    return food !== row.food || amount !== row.amount || note !== row.note
  })) return true
  const answers = collectMealDetails(draft.input.rows, draft.details ?? [])
  const before = collectMealDetails(baseline.input.rows, baseline.details ?? [])
  return answers.length !== before.length || answers.some(({ rowIndex, kind, answer }, index) => {
    const detail = before[index]
    return rowIndex !== detail.rowIndex || kind !== detail.kind || answer !== detail.answer
  })
}

export function saveMealDraft(member: string, draft?: MealEditorDraft, storage = globalThis.localStorage) {
  return save(member, 'editor', draft, storage)
}

export function loadMealAnswers(member: string, id: string, revision: number) {
  const draft = load<{ revision: number; choices: Record<string, string> }>(member, 'answers.' + id, globalThis.localStorage)
  return draft?.revision === revision ? draft.choices : undefined
}

export function saveMealAnswers(member: string, id: string, revision: number, choices?: Record<string, string>) {
  return save(member, 'answers.' + id, choices && { revision, choices }, globalThis.localStorage)
}
