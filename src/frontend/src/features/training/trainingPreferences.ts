const settings = ['rest', 'exact', 'daily', 'overlay'] as const

export type TrainingPreference = typeof settings[number]
export type TrainingPreferences = Partial<Record<TrainingPreference | 'introDismissed', boolean>>

function preferenceKey(owner: string, setting: TrainingPreference): string {
  return setting === 'overlay' ? `fitness-coach.workout-overlay.${owner}` : `fitness-coach.notification.${setting}.${owner}`
}

function introKey(owner: string): string {
  return `fitness-coach.training-reminder-intro.${owner}`
}

export function legacyTrainingPreferences(owner: string): TrainingPreferences {
  const preferences: TrainingPreferences = {}
  try {
    for (const setting of settings) {
      const value = localStorage.getItem(preferenceKey(owner, setting))
      if (value === '1' || value === 'on') preferences[setting] = true
      else if (value === '0' || value === 'off') preferences[setting] = false
    }
    if (localStorage.getItem(introKey(owner)) === '1') preferences.introDismissed = true
  } catch { /* The account's saved device preferences remain available. */ }
  return preferences
}

export function mirrorTrainingPreferences(owner: string, preferences: TrainingPreferences): void {
  try {
    for (const setting of settings) {
      const value = preferences[setting]
      if (value !== undefined) {
        const stored = setting === 'overlay' ? (value ? '1' : '0') : (value ? 'on' : 'off')
        localStorage.setItem(preferenceKey(owner, setting), stored)
      }
    }
    if (preferences.introDismissed) localStorage.setItem(introKey(owner), '1')
  } catch { /* The IndexedDB transaction is the source of truth. */ }
}
