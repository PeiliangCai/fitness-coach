import type { UpdateOffer } from '../../platform/updates'

const reminderDelay = 6 * 60 * 60_000

export function createUpdateReminder(storage: () => Pick<Storage, 'getItem' | 'setItem'>) {
  const deferred = new Map<UpdateOffer['kind'], { key: string; until: number }>()
  const storageKey = (kind: UpdateOffer['kind']) => `fitness.update.reminder.${kind}`

  function postpone(offer: UpdateOffer, now = Date.now()) {
    const record = { key: offer.key, until: now + reminderDelay }
    deferred.set(offer.kind, record)
    try { storage().setItem(storageKey(offer.kind), JSON.stringify(record)) } catch { /* Storage may be unavailable. */ }
  }

  function remaining(offer: UpdateOffer, now = Date.now()) {
    let record = deferred.get(offer.kind)
    if (!record) {
      try { record = JSON.parse(storage().getItem(storageKey(offer.kind)) ?? 'null') ?? undefined } catch { /* Ignore stale data. */ }
    }
    const delay = record?.key === offer.key ? record.until - now : 0
    return delay > 0 && delay <= reminderDelay ? delay : 0
  }

  return { postpone, remaining, isPostponed: (offer: UpdateOffer, now = Date.now()) => remaining(offer, now) > 0 }
}
