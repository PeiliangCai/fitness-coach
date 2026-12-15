import type { CoachDraft } from './coachConversation'

type Version = number | 'previous'

const selection = /^(?:(?:我)?(?:还是|就|想|决定)|那就|请(?:帮我)?|帮我)?\s*(?:想\s*)?(?:采用|采纳|使用|沿用|选用|用|选|改回|换回|回到|恢复)\s*(上一版|上版|首版|原版|最初(?:的?那一?版|一版)?|第\s*([0-9]+|[一二两三四五六七八九十]+)\s*版)(?:的)?(?:训练)?(?:计划|方案|草案)?(?:吧|就好|即可)?[。！!]*$/u

export function requestedPlanVersion(content: string): Version | undefined {
  const matched = selection.exec(content.normalize('NFKC').trim())
  if (!matched) return
  const [, label, number] = matched
  if (label === '上一版' || label === '上版') return 'previous'
  if (!number) return 1
  if (/^\d+$/u.test(number)) {
    const value = Number(number)
    if (Number.isSafeInteger(value) && value > 0) return value
    return
  }
  const digit = (text: string) => ' 一二三四五六七八九'.indexOf(text.replace('两', '二'))
  if (number.length === 1 && number !== '十') return digit(number)
  const match = /^([一二两三四五六七八九]?)十([一二三四五六七八九]?)$/u.exec(number)
  if (match) return (match[1] ? digit(match[1]) : 1) * 10 + (match[2] ? digit(match[2]) : 0)
}

function lineage(draft: CoachDraft, byId: ReadonlyMap<string, CoachDraft>): CoachDraft[] | undefined {
  const ancestors = [draft]
  const seen = new Set([draft.id])
  let parentId = draft.previousDraftId
  while (parentId) {
    const parent = byId.get(parentId)
    if (!parent || seen.has(parentId)) return
    ancestors.push(parent)
    seen.add(parentId)
    parentId = parent.previousDraftId
  }
  return ancestors.reverse()
}

export function findPlanVersion(drafts: readonly CoachDraft[], version: Version, editingId?: string): {
  draft?: CoachDraft; choices: CoachDraft[]; ambiguous?: boolean
} {
  const editing = drafts.find((draft) => draft.id === editingId && draft.proposal.plan)
  const candidates = drafts.filter((draft) => draft.intent === (editing?.intent ?? 'plan') && draft.proposal.plan)
  const byId = new Map(candidates.map((draft) => [draft.id, draft]))
  const select = (path: CoachDraft[]) => version === 'previous' ? path.at(-2) : path[version - 1]

  let activePath: CoachDraft[] | undefined
  if (editing) {
    activePath = lineage(editing, byId)
    const draft = activePath && select(activePath)
    if (draft) return { draft, choices: [] }
    if (!activePath || version === 'previous') return { choices: activePath ?? [editing] }
  }

  const parents = new Set(candidates.map((draft) => draft.previousDraftId))
  const paths = candidates.filter((draft) => !parents.has(draft.id)).map((draft) => lineage(draft, byId))
  if (paths.some((path) => !path)) return { choices: activePath ?? candidates }
  const related = paths.flatMap((path) => path && (!editing || path.includes(editing)) ? [path] : [])
  if (!editing && new Set(related.flat()).size !== candidates.length) return { choices: candidates }
  const matching = [...new Set(related.flatMap((path) => select(path) ?? []))]
  const distinctPlans = new Set(related.map(([root]) => root.id)).size > 1
  if (matching.length === 1 && !distinctPlans) return { draft: matching[0], choices: [] }
  const choices = matching.length > 1 ? matching : [...new Set(related.flat())]
  return { choices: choices.length ? choices : candidates, ambiguous: distinctPlans || matching.length > 1 }
}
