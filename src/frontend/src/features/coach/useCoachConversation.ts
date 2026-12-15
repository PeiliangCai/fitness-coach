import { ref, shallowRef, watch } from 'vue'
import { client } from '../../core/client'
import type { RecordChange } from '../../core/types'
import { restoreCoachComposer } from './coachComposer'
import {
  emptyCoachConversation, mergeCoachPlanIntake, persistCoachConversation, restoreCoachConversation, restorePlanRequestMessage,
  type CoachConversation,
} from './coachConversation'
import { coachChanges, coachDeviceId, isLocalCoachMessage, mergeCoachRecords, withMessageOrder, type CoachRecord } from './coachRecords'

export function useCoachConversation(userId: string, goal?: string) {
  const resetGeneration = client.state.resetGeneration
  const currentAccount = () => client.state.session?.userId === userId && client.state.resetGeneration === resetGeneration
  const deviceId = coachDeviceId()
  const defaults = emptyCoachConversation(goal)
  const savedConversation = restoreCoachConversation(userId, goal)
  const restored = withMessageOrder(restoreCoachComposer(savedConversation))
  const journal = new Map<string, RecordChange>()
  let lastUpdate = 0
  let writing: Promise<boolean> | undefined
  const cacheError = ref(false)
  const records = () => client.list<CoachRecord>('coach')

  const initial = restored.journal ?? coachChanges(defaults, restored, deviceId, Date.now())
    .filter(({ id }) => !records().some((entry) => entry.id === id))
  for (const change of initial) {
    if (change.kind === 'coach') journal.set(change.id, change)
  }

  const snapshot = () => [...journal.values()]
  function merge(local: CoachConversation): CoachConversation {
    const { composer, composerDrafts, askInstead, revision, planIntake, nutritionIntake, nutritionRequest } = local
    const merged = mergeCoachRecords(defaults, records(), snapshot(), local.messages.filter(isLocalCoachMessage))
    return {
      ...merged, composer, composerDrafts, askInstead, revision, nutritionIntake, nutritionRequest,
      planIntake: mergeCoachPlanIntake(merged, planIntake),
    }
  }
  const conversation = shallowRef(merge(restored))

  function remember() {
    if (!currentAccount()) return
    const { composerDrafts, messages, planIntake, nutritionIntake, nutritionRequest } = conversation.value
    const localMessages = messages.filter(isLocalCoachMessage)
    const saved = persistCoachConversation(userId, {
      ...conversation.value, messages: localMessages, drafts: [], journal: snapshot(),
    })
    cacheError.value = !saved && Boolean(journal.size || composerDrafts || localMessages.length || planIntake || nutritionIntake || nutritionRequest)
  }

  function reconcile() {
    if (!currentAccount()) return
    conversation.value = merge(conversation.value)
    remember()
  }

  watch(records, reconcile, { flush: 'sync' })

  async function writePending() {
    while (journal.size && currentAccount()) {
      const batch = snapshot()
      try {
        await client.saveMany(batch, userId, resetGeneration)
      } catch {
        cacheError.value = true
        return false
      }
      for (const change of batch) {
        if (journal.get(change.id) === change) journal.delete(change.id)
      }
      reconcile()
    }
    return journal.size === 0
  }

  async function flush() {
    if (writing) return writing
    writing = writePending()
    try {
      return await writing
    } finally {
      writing = undefined
    }
  }

  function store(value: CoachConversation) {
    if (!currentAccount()) return
    const next = withMessageOrder(value)
    const otherUpdates = records().flatMap(({ data }) => data.type === 'settings' ? [data.updatedAt] : [])
    lastUpdate = Math.max(Date.now(), lastUpdate + 1, ...otherUpdates.map((time) => time + 1))
    for (const change of coachChanges(conversation.value, next, deviceId, lastUpdate)) journal.set(change.id, change)
    conversation.value = next
    remember()
    if (journal.size) void flush()
  }

  const recovered = restorePlanRequestMessage(conversation.value)
  if (recovered !== conversation.value) store(recovered)
  else if (journal.size || savedConversation.composer) remember()
  if (journal.size) void flush()
  return { conversation, cacheError, store, flush }
}
