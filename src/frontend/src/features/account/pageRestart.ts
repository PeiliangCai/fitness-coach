import { computed, onScopeDispose, ref, shallowReadonly, watch, type Ref } from 'vue'
import type { ApplyResult, UpdateBlock } from '../../platform/updates'

export const pageRestartNoticeMs = 1_800
export const pageRestartHeading = '页面更新已就绪'
export type PageRestartBlock = UpdateBlock | 'typing'

export const pageRestartMessages: Record<PageRestartBlock | 'error', string> = {
  draft: '保存或取消编辑后，应用会自动重开。',
  busy: '当前操作完成后，应用会自动重开。',
  typing: '完成输入后，应用会自动重开。',
  error: '应用未能重新打开。可以重试页面更新。',
}

interface PageRestartOptions {
  version: Readonly<Ref<number | undefined>>
  foreground: Readonly<Ref<boolean>>
  block: Readonly<Ref<PageRestartBlock | undefined>>
  apply: (version: number, stillReady: () => boolean) => Promise<ApplyResult>
  afterPaint?: () => Promise<void>
}

function afterNextPaint() {
  return new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
}

export function usePageRestart({ version, foreground, block, apply, afterPaint = afterNextPaint }: PageRestartOptions) {
  const showing = ref(false)
  const applying = ref<number>()
  const failedVersion = ref<number>()
  const readyVersion = computed(() => foreground.value && !block.value ? version.value : undefined)
  const failed = computed(() => version.value !== undefined && failedVersion.value === version.value)
  const waitReason = computed(() => {
    if (!foreground.value || version.value === undefined || showing.value) return
    return failed.value ? 'error' as const : block.value
  })
  let readiness = 0

  // A return to the same version after losing focus or starting an edit needs a fresh notice.
  watch(readyVersion, () => { readiness += 1 }, { flush: 'sync' })
  onScopeDispose(() => { readiness += 1 })

  watch([readyVersion, failed, applying], ([expected, hasFailed, inFlight], _previous, onCleanup) => {
    showing.value = expected !== undefined && !hasFailed && (inFlight === undefined || inFlight === expected)
    if (!showing.value || expected === undefined || inFlight !== undefined) return

    const generation = readiness
    let cancelled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    onCleanup(() => {
      cancelled = true
      clearTimeout(timer)
    })
    void afterPaint().then(() => {
      if (!cancelled) timer = setTimeout(() => { void restart(expected, generation) }, pageRestartNoticeMs)
    })
  }, { immediate: true, flush: 'sync' })

  async function restart(expected: number, generation: number) {
    const stillReady = () => readiness === generation && readyVersion.value === expected
    if (!stillReady() || applying.value !== undefined) return
    applying.value = expected
    const result = await apply(expected, stillReady).catch(() => 'error' as const)
    if (result === 'restarting') return
    if (stillReady()) failedVersion.value = expected
    applying.value = undefined
  }

  function retry() {
    if (failed.value) failedVersion.value = undefined
  }

  return { showing: shallowReadonly(showing), failed, waitReason, retry }
}
