import { computed, onUnmounted, watch } from 'vue'
import { notifications } from '../../core/notifications'
import { androidCountdownVoice, androidRestReminder } from '../../platform/android-rest-reminder'
import { playWebCountdownVoice, sameRest, stopWebCountdownVoice } from '../../platform/rest-alert'
import type { Workout } from '../records/types'
import { currentCourseStep } from './courseWorkout'
import { createCountdownVoice, type VoiceCountdown } from './countdownVoice'
import { restReminder } from './workout'

export function useTrainingVoice(selected: () => { id: string; data: Workout } | undefined, visible: () => boolean) {
  const preparation = computed(() => {
    const workout = selected()?.data
    if (!workout || workout.status !== 'inProgress' || workout.pausedUntil) return
    if (!workout.course) return workout.activeSet ? Date.parse(workout.activeSet.startedAt) : undefined
    const current = currentCourseStep(workout, 0)
    if (current?.step.kind !== 'rest') return current?.timer?.runningSince
  })
  const voiceEnabled = computed(() => {
    const mode = notifications.state.restStatus?.deviceMode
    return notifications.state.restEnabled && !notifications.state.activeAlert && mode !== 'silent' && mode !== 'dnd'
  })

  if (androidCountdownVoice && androidRestReminder) {
    const bridge = androidRestReminder
    function send(deadline: number | null) {
      void bridge.syncPreparationVoice({ deadline }).catch(() => undefined)
    }
    watch([preparation, visible, () => notifications.state.restEnabled], ([deadline, shown, enabled]) => {
      send(shown && enabled && deadline !== undefined && deadline > Date.now() ? deadline : null)
    }, { immediate: true, flush: 'sync' })
    onUnmounted(() => send(null))
    return
  }

  const cue = createCountdownVoice((seconds, current) => {
    void playWebCountdownVoice(seconds, () => current() && voiceEnabled.value && visible())
  }, stopWebCountdownVoice)
  watch(() => {
    const entry = selected()
    if (!entry || !visible() || !voiceEnabled.value || !notifications.state.foreground) return []
    const windows: VoiceCountdown[] = []
    if (preparation.value !== undefined) windows.push({ id: `${entry.id}|prepare`, endsAt: preparation.value })
    const reminder = restReminder(entry.id, entry.data)
    if (reminder && sameRest(reminder, notifications.state.restTarget)) {
      windows.push({ id: `${entry.id}|timed`, endsAt: Date.parse(reminder.dueAt), beginsAt: reminder.voiceStartsAt })
    }
    return windows
  }, cue, { immediate: true, flush: 'sync' })
  onUnmounted(() => cue([]))
}
