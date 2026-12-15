import { ref } from 'vue'
import { client } from '../core/client'

const currentLocalUser = ref<string>()

function key(userId: string) {
  return client.storageKey('fitness-coach.local-service.' + userId)
}

export function markLocalService(userId: string) {
  currentLocalUser.value = userId
  try {
    localStorage.setItem(key(userId), '1')
  } catch {
    // The banner is still available for this run.
  }
}

export function isLocalService(userId?: string) {
  if (!userId) return false
  if (currentLocalUser.value === userId) return true
  try {
    return localStorage.getItem(key(userId)) === '1'
  } catch {
    return false
  }
}
