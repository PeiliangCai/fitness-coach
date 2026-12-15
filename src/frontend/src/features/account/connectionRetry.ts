export async function waitForConnectionRetry(retry: () => Promise<void>, signal: AbortSignal, timeoutMs = 8_000) {
  const abortReason = () => signal.reason ?? new DOMException('连接检查已取消。', 'AbortError')
  if (signal.aborted) throw abortReason()
  let cancelWait: (() => void) | undefined
  const stopped = new Promise<never>((_, reject) => {
    cancelWait = () => reject(abortReason())
    signal.addEventListener('abort', cancelWait, { once: true })
  })
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    const deadline = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error('连接检查暂未完成，可稍后重试。')), timeoutMs)
    })
    const pending = Promise.resolve().then(() => {
      if (signal.aborted) throw abortReason()
      return retry()
    })
    await Promise.race([pending, stopped, deadline])
  } finally {
    clearTimeout(timeout)
    if (cancelWait) signal.removeEventListener('abort', cancelWait)
  }
}
