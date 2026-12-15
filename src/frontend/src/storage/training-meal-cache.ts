import { resetCoachConversation } from '../core/training-meal-reset';
import type { CoachConversation } from '../features/coach/coachConversation';
import type { StoredCoachWork } from '../features/coach/coachTask';

export const mealDraftPrefix = (userId: string) => 'fitness-coach.meal-drafts.v1.' + userId + '.';
export const coachConversationKey = (userId: string) => 'fitness-coach.coach-conversation.v2.' + userId;
export const coachWorkKey = (userId: string) => 'fitness-coach.coach-work.v1.' + userId;
export const workoutResumeKey = (userId: string) => 'fitness.update.workout.' + userId;

export function resetCacheKey(key: string, generation: number): string {
  return generation > 0 ? `training-meal-reset-${generation}:${key}` : key;
}

function savedConversation(storage: Storage, previousCoachKey: string, legacyKey: string): CoachConversation | undefined {
  try {
    const cached = JSON.parse(storage.getItem(previousCoachKey) ?? 'null') as CoachConversation | null;
    if (cached?.version === 2 && Array.isArray(cached.messages) && Array.isArray(cached.drafts) && cached.preferences &&
      typeof cached.composer === 'string' && (cached.tier === 'basic' || cached.tier === 'premium')) {
      return resetCoachConversation(cached);
    }
    const legacy = JSON.parse(storage.getItem(legacyKey) ?? 'null') as StoredCoachWork | null;
    if (legacy?.task?.input && (legacy.task.tier === 'basic' || legacy.task.tier === 'premium')) {
      const { workoutId: _removed, ...preferences } = legacy.task.input;
      return { version: 2, tier: legacy.task.tier, stage: 'open', preferences, messages: [], drafts: [], composer: '' };
    }
  } catch {
    // A cache that could not be reopened is discarded with the other old drafts.
  }
}

export function resetTrainingMealCache(userId: string, generation: number, scopeKey: (key: string) => string,
  storage?: Storage): void {
  if (!generation) return;
  try {
    storage ??= globalThis.localStorage;
    if (!storage) return;
    const markerKey = scopeKey('fitness-coach.training-meal-reset.' + userId);
    const previous = Number(storage.getItem(markerKey)) || 0;
    if (previous >= generation) return;
    const oldKey = (key: string) => scopeKey(resetCacheKey(key, previous));
    const previousCoachKey = oldKey(coachConversationKey(userId));
    const currentCoachKey = scopeKey(resetCacheKey(coachConversationKey(userId), generation));
    const legacyKey = scopeKey(coachWorkKey(userId));
    if (storage.getItem(currentCoachKey) === null) {
      const saved = savedConversation(storage, previousCoachKey, legacyKey);
      if (saved) storage.setItem(currentCoachKey, JSON.stringify(saved));
    }
    storage.removeItem(previousCoachKey);
    storage.removeItem(legacyKey);
    storage.removeItem(oldKey(workoutResumeKey(userId)));
    const prefix = oldKey(mealDraftPrefix(userId));
    for (let index = storage.length - 1; index >= 0; index -= 1) {
      const key = storage.key(index);
      if (key?.startsWith(prefix) && (key === prefix + 'editor' || key.startsWith(prefix + 'answers.'))) {
        storage.removeItem(key);
      }
    }
    storage.setItem(markerKey, String(generation));
  } catch {
    // Generation-specific keys keep old drafts inaccessible even if storage is unavailable.
  }
}
