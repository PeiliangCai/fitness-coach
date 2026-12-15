import { computed, ref, watch } from 'vue'

export function useSetPreparation(startsAt: () => number | undefined, now: () => number, visible: () => boolean) {
  const tick = ref(Date.now())
  const seconds = computed(() => {
    const start = startsAt()
    if (start === undefined || !Number.isFinite(start)) return 0
    return Math.max(0, Math.ceil((start - Math.max(now(), tick.value)) / 1000))
  })

  watch([startsAt, visible], ([start, shown], _previous, cleanup) => {
    if (start === undefined || !Number.isFinite(start) || !shown) return
    let timer: ReturnType<typeof setTimeout> | undefined
    function update() {
      tick.value = Date.now()
      const remaining = start! - tick.value
      if (remaining > 0) timer = setTimeout(update, (remaining - 1) % 1000 + 1)
    }
    update()
    cleanup(() => clearTimeout(timer))
  }, { immediate: true, flush: 'sync' })

  return seconds
}
