import { client, newId } from '../../core/client'
import type { RecordChange, RecordEnvelope } from '../../core/types'
import type { CoachConversation, CoachDraft, CoachMessage } from './coachConversation'
import { readTrainingAbility, type TrainingAbility } from './trainingAbility'

type Settings = Pick<CoachConversation, 'tier' | 'stage' | 'preferences' | 'workout'>

export type CoachRecord =
  | { type: 'message'; message: CoachMessage }
  | { type: 'draft'; draft: CoachDraft; order: number }
  | { type: 'settings'; settings: Settings; updatedAt: number }
  | { type: 'trainingAbility'; ability: TrainingAbility }
  | { type: 'dismissed' }

export const messageRecordId = (id: string) => 'message-' + id
export const draftRecordId = (id: string) => 'draft-' + id
const trainingAbilityRecordId = 'training-ability'

export function coachDeviceId(storage = globalThis.localStorage) {
  const key = client.storageKey('fitness-coach.coach-device.v1')
  try {
    const previous = storage.getItem(key)
    if (previous && /^[0-9a-f-]{36}$/i.test(previous)) return previous
    const id = newId()
    storage.setItem(key, id)
    return id
  } catch {
    return newId()
  }
}

export function coachSettings({ tier, stage, preferences, workout }: CoachConversation): Settings {
  return { tier, stage, preferences, workout }
}

export function isLocalCoachMessage(entry: CoachMessage) {
  return Boolean(entry.localOnly || entry.request && !entry.request.started)
}

export function withMessageOrder(conversation: CoachConversation) {
  const messages = new Map<string, CoachMessage>()
  let order = conversation.messages.reduce((time, entry) => Math.max(time, entry.order ?? 0), Date.now())
  for (const entry of conversation.messages) {
    const recordedOrder = entry.replyTo ? messages.get(entry.replyTo)?.order : undefined
    messages.set(entry.id, entry.order === undefined ? { ...entry, order: recordedOrder ?? ++order } : entry)
  }
  return { ...conversation, messages: [...messages.values()] }
}

export function coachChanges(
  current: CoachConversation, next: CoachConversation, deviceId: string, updatedAt: number,
): RecordChange[] {
  const changes: RecordChange[] = []
  const record = (id: string, data: CoachRecord) => changes.push({ kind: 'coach', id, data })
  const currentMessages = new Map(current.messages.filter((entry) => !isLocalCoachMessage(entry)).map((entry) => [entry.id, entry]))
  for (const entry of next.messages) {
    if (entry.id !== 'welcome' && !isLocalCoachMessage(entry) && currentMessages.get(entry.id) !== entry) {
      record(messageRecordId(entry.id), { type: 'message', message: entry })
    }
    currentMessages.delete(entry.id)
  }
  for (const id of currentMessages.keys()) {
    if (id !== 'welcome') record(messageRecordId(id), { type: 'dismissed' })
  }

  const currentDrafts = new Map(current.drafts.map((draft) => [draft.id, draft]))
  const draftOrder = new Map(next.messages.flatMap((message) => message.draftId ? [[message.draftId, message.order ?? 0]] : []))
  for (const draft of next.drafts) {
    if (currentDrafts.get(draft.id) !== draft) record(draftRecordId(draft.id), { type: 'draft', draft, order: draftOrder.get(draft.id) ?? 0 })
  }

  const settings = coachSettings(next)
  if (JSON.stringify(coachSettings(current)) !== JSON.stringify(settings)) {
    record('settings-' + deviceId, { type: 'settings', settings, updatedAt })
  }
  if (next.trainingAbility && JSON.stringify(current.trainingAbility) !== JSON.stringify(next.trainingAbility)) {
    record(trainingAbilityRecordId, { type: 'trainingAbility', ability: next.trainingAbility })
  }
  return changes
}

export function mergeCoachRecords(
  defaults: CoachConversation, records: readonly Pick<RecordEnvelope<CoachRecord>, 'id' | 'data'>[],
  journal: readonly RecordChange[], localMessages: readonly CoachMessage[] = [],
): CoachConversation {
  const entries = new Map(records.map(({ id, data }) => [id, data]))
  for (const { id, data } of journal) entries.set(id, data as CoachRecord)
  const messages: CoachMessage[] = []
  const drafts: Array<{ draft: CoachDraft; order: number }> = []
  let latest: { id: string; record: Extract<CoachRecord, { type: 'settings' }> } | undefined
  for (const [id, entry] of entries) {
    if (entry.type === 'message' && entry.message?.id && id === messageRecordId(entry.message.id)) {
      messages.push(entry.message)
    } else if (entry.type === 'draft' && entry.draft?.id && entry.draft.proposal && id === draftRecordId(entry.draft.id)) {
      drafts.push(entry)
    } else if (entry.type === 'settings' && id.startsWith('settings-') && entry.settings?.preferences) {
      if (!latest || entry.updatedAt > latest.record.updatedAt || (entry.updatedAt === latest.record.updatedAt && id > latest.id)) {
        latest = { id, record: entry }
      }
    }
  }
  for (const entry of localMessages) {
    if (isLocalCoachMessage(entry) && !entries.has(messageRecordId(entry.id))) messages.push(entry)
  }
  const replies = new Map(messages.flatMap((entry) => entry.replyTo ? [[entry.replyTo, entry]] : []))
  const ordered = messages.filter((entry) => !entry.replyTo)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id))
    .flatMap((entry) => {
      const reply = replies.get(entry.id)
      if (!reply) return [entry]
      const { request: _request, ...settled } = entry
      return [settled, reply]
    })
  const orderedDrafts = drafts.sort((a, b) => a.order - b.order || a.draft.id.localeCompare(b.draft.id)).map(({ draft }) => draft)
  const trainingAbility = entries.get(trainingAbilityRecordId)
  return {
    ...defaults, ...(latest && coachSettings({ ...defaults, ...latest.record.settings })),
    trainingAbility: trainingAbility?.type === 'trainingAbility' ? readTrainingAbility(trainingAbility.ability) : undefined,
    messages: [...defaults.messages, ...ordered], drafts: orderedDrafts,
  }
}
