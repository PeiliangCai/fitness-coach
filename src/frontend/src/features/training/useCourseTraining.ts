import { App as NativeApp } from '@capacitor/app'
import { Capacitor, type PluginListenerHandle } from '@capacitor/core'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { notifications } from '../../core/notifications'
import type { Workout } from '../records/types'
import { errorMessage } from '../records/validation'
import { completeCourseStep, continueCourseAtDeadline, currentCourseStep, pauseCourseStep, startCourseStep } from './courseWorkout'

type CourseRecord = { id: string; data: Workout }
export type CourseCommand = 'start' | 'pause' | 'cancelPreparation' | 'complete' | 'deadline'

export function useCourseTraining(options: {
  selected: () => CourseRecord | undefined
  visible: () => boolean
  save: (id: string, updated: Workout, expected: Workout, cancelPrevious: boolean) => Promise<void>
}) {
  const busy = ref(false)
  const error = ref('')
  const foreground = ref(typeof document !== 'undefined' && document.visibilityState === 'visible')
  const nativeActive = ref(true)
  const visibleId = computed(() => {
    const record = options.selected()
    if (record?.data.course && options.visible() && foreground.value && nativeActive.value) return record.id
  })
  let visibleSince = Date.now()
  let timeout: ReturnType<typeof setTimeout> | undefined
  let failedDeadline: string | undefined
  let nativeListener: PluginListenerHandle | undefined
  let disposed = false

  const deadlineKey = (id: string, index: number, dueAt: number) => `${id}|${index}|${dueAt}`
  function updateVisibility() {
    foreground.value = document.visibilityState === 'visible'
  }

  onMounted(() => {
    updateVisibility()
    document.addEventListener('visibilitychange', updateVisibility)
    if (!Capacitor.isNativePlatform()) return
    void NativeApp.addListener('appStateChange', ({ isActive }) => { nativeActive.value = isActive }).then((listener) => {
      if (disposed) return listener.remove()
      nativeListener = listener
    }).catch(() => undefined)
  })
  onUnmounted(() => {
    disposed = true
    clearTimeout(timeout)
    document.removeEventListener('visibilitychange', updateVisibility)
    void nativeListener?.remove().catch(() => undefined)
  })

  watch(visibleId, (id, previous) => {
    visibleSince = Date.now()
    if (id === previous || !id) return
    error.value = ''
    failedDeadline = undefined
  }, { flush: 'sync' })

  function armDeadline() {
    clearTimeout(timeout)
    const record = options.selected()
    if (!record || record.id !== visibleId.value || record.data.pausedUntil || busy.value) return
    const now = Date.now()
    const current = currentCourseStep(record.data, now)
    if (current?.dueAt === undefined || failedDeadline === deadlineKey(record.id, current.index, current.dueAt)) return
    timeout = setTimeout(() => {
      if (current.dueAt! > Date.now()) armDeadline()
      else void command('deadline', current.index, undefined, record.id, false)
    }, Math.min(2_147_483_647, Math.max(0, current.dueAt - now)))
  }

  watch([options.selected, visibleId, busy], armDeadline, { immediate: true })

  async function command(action: CourseCommand, index: number, reps?: number, expectedId = visibleId.value, userAction = true) {
    const record = options.selected()
    if (!record || !expectedId || record.id !== expectedId || record.id !== visibleId.value || busy.value) return
    const now = Date.now()
    const current = currentCourseStep(record.data, now)
    if (!current || current.index !== index) return
    const dueAt = current.dueAt
    if (action === 'deadline' && (dueAt === undefined || now < dueAt)) return
    const cancelPreparation = action === 'cancelPreparation'
    const runningSince = current.timer?.runningSince
    if (cancelPreparation && (current.step.kind === 'rest' || runningSince === undefined || now >= runningSince)) return
    const manual = action === 'complete'
    const startNext = manual || (dueAt !== undefined && continueCourseAtDeadline(dueAt, now, visibleSince))
    const updated = action === 'start' ? startCourseStep(record.data, index, now)
      : action === 'pause' || cancelPreparation ? pauseCourseStep(record.data, index, now)
        : completeCourseStep(record.data, index, now, startNext, reps, manual)
    if (updated === record.data) return
    const cancelPrevious = dueAt !== undefined && (manual || cancelPreparation)
    if (action === 'start' || manual) notifications.prepareForTraining()
    if (userAction && !cancelPrevious) notifications.acknowledgeTrainingAlert(record.id)
    busy.value = true
    error.value = ''
    failedDeadline = undefined
    try {
      await options.save(record.id, updated, record.data, cancelPrevious)
    } catch (failure) {
      const latest = options.selected()
      if (latest?.id !== record.id || latest.data.course?.stepIndex !== index) return
      error.value = errorMessage(failure)
      if (action === 'deadline') failedDeadline = deadlineKey(record.id, index, current.dueAt!)
    } finally {
      busy.value = false
    }
  }

  return { busy, error, command }
}
