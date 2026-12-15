import { onMounted, onScopeDispose, ref, shallowRef, watch, type Ref } from 'vue'
import { ApiError } from '../../core/api'
import { client } from '../../core/client'
import type { FeedbackReport } from '../../core/feedback'

export function useFeedbackOutbox(account: Readonly<Ref<string | undefined>>) {
  const reports = shallowRef<FeedbackReport[]>([])
  const sending = ref(false)
  const failed = ref(false)
  const tracked = ref<string>()
  const delivered = ref<string>()
  let running: { account: string; revision: number; task: Promise<void> } | undefined
  let retry: ReturnType<typeof setTimeout> | undefined
  let revision = 0
  let retryDelay = 12_000

  function current(user: string, expected: number) {
    return account.value === user && revision === expected
  }

  function scheduleRetry() {
    clearTimeout(retry)
    if (document.visibilityState !== 'visible' || !canContactService()) return
    retry = setTimeout(() => { void flush() }, retryDelay)
    retryDelay = Math.min(60_000, retryDelay * 2)
  }

  function canContactService() {
    return client.state.online && client.state.serviceStatus === 'available'
  }

  async function deliver(user: string, expected: number) {
    const pending = await client.pendingFeedback(user)
    if (!current(user, expected)) return
    reports.value = pending
    if (!pending.length || !canContactService()) return

    failed.value = false
    sending.value = true
    try {
      for (const report of pending) {
        if (!current(user, expected) || !canContactService()) break
        try {
          await client.sendFeedback(user, report)
          if (!current(user, expected)) break
          retryDelay = 12_000
          reports.value = reports.value.filter(({ reportId }) => reportId !== report.reportId)
          if (tracked.value === report.reportId) delivered.value = report.reportId
        } catch (error) {
          if (!current(user, expected)) break
          failed.value = true
          if (error instanceof ApiError && error.retryable) {
            scheduleRetry()
            break
          }
        }
      }
    } finally {
      if (current(user, expected)) sending.value = false
    }
  }

  function flush(): Promise<void> {
    const user = account.value
    if (!user) return Promise.resolve()
    const expected = revision
    if (running?.account === user && running.revision === expected) return running.task
    clearTimeout(retry)
    const task = deliver(user, expected).catch(() => {
      if (current(user, expected)) failed.value = true
    }).finally(() => {
      if (running?.task === task) running = undefined
    })
    running = { account: user, revision: expected, task }
    return task
  }

  async function queued(report: FeedbackReport, user: string) {
    if (account.value !== user) return
    const expected = revision
    const previous = running?.task
    tracked.value = report.reportId
    if (!reports.value.some(({ reportId }) => reportId === report.reportId)) reports.value = [...reports.value, report]
    await previous
    if (current(user, expected)) await flush()
  }

  function onVisible() {
    if (document.visibilityState === 'visible') void flush()
    else clearTimeout(retry)
  }

  watch(account, () => {
    revision += 1
    clearTimeout(retry)
    retryDelay = 12_000
    sending.value = false
    failed.value = false
    tracked.value = undefined
    delivered.value = undefined
    reports.value = []
    void flush()
  }, { immediate: true, flush: 'sync' })

  watch(canContactService, (available) => { if (available) void flush() })
  onMounted(() => document.addEventListener('visibilitychange', onVisible))
  onScopeDispose(() => {
    revision += 1
    clearTimeout(retry)
    document.removeEventListener('visibilitychange', onVisible)
  })

  return { reports, sending, failed, delivered, queued, flush }
}
