import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { client, newId } from '../../core/client'
import { canTrackRun, runHost, runOwner, type RunAction, type RunSession } from '../../platform/run'
import { useUpdateGuard } from '../../platform/updates'
import { runMetrics, type RunPoint } from './runMetrics'
import { packRoute, signalReady, summarizeRun, unpackRoute, type Route, type RunSummary } from './runRecords'

const errors: Record<string, string> = {
  denied: '定位权限未开启。请在系统设置中允许修身录在使用时获取位置。',
  approximate: '当前只能获取大致位置。请在系统定位权限中为修身录开启精确位置。',
  disabled: '请打开手机的定位服务，再试一次。',
  weak: '还未获得稳定定位。请到室外开阔处，等信号稳定后再试。',
  unavailable: '当前设备无法使用跑步定位，请检查系统设置和应用版本。',
  busy: '手机上仍有跑步任务，请先返回原账号处理。',
}

export function useRun(shown: () => boolean, foreground: () => boolean) {
  const user = client.state.session!.userId
  const generation = client.state.resetGeneration
  const sameUser = () => client.state.session?.userId === user && generation === client.state.resetGeneration
  const available = canTrackRun()
  const owner = available ? runOwner(client.storageKey(user)) : undefined
  const session = shallowRef<RunSession>()
  const busy = ref(false)
  const problem = ref('')
  const ready = ref(!available)
  const countdown = ref(0)
  const points: RunPoint[] = []
  const metrics = shallowRef(runMetrics([], 0))
  const status = computed(() => session.value?.state ?? 'idle')
  let alive = true
  let reading: Promise<void> | undefined
  let interval: ReturnType<typeof setInterval> | undefined
  let countdownTimer: ReturnType<typeof setInterval> | undefined
  let prepareTimeout: ReturnType<typeof setTimeout> | undefined
  const active = () => alive && sameUser()
  const watching = () => active() && shown() && foreground()
  useUpdateGuard(() => busy.value || countdown.value ? 'busy' : undefined)

  function failure(error: unknown) {
    if (!active()) return
    const code = (error as { code?: string })?.code
    problem.value = code && errors[code] || '暂时无法更新跑步状态，请重试。'
  }

  async function loadSnapshot() {
    if (!owner) return
    let id = session.value?.id
    const scope = await owner
    while (active()) {
      const result = await runHost.snapshot({ owner: scope, id, offset: points.length })
      if (!active()) return
      if (!result.session) {
        session.value = undefined
        if (points.length) {
          points.length = 0
          metrics.value = runMetrics([], 0)
        }
        break
      }
      if (result.offset === 0) points.length = 0
      if (result.offset !== points.length || result.total < result.offset + result.points.length) throw new Error('invalid run page')
      id = result.session.id
      points.push(...result.points)
      if (points.length < result.total) {
        if (!result.points.length) throw new Error('empty run page')
        continue
      }
      session.value = result.session
      metrics.value = runMetrics(points, result.session.elapsedMs)
      break
    }
    ready.value = true
  }

  function refresh() {
    if (!reading) reading = loadSnapshot().finally(() => { reading = undefined })
    return reading
  }
  function poll(force = false) {
    if (!available || !active() || busy.value || (!force && (!watching() || !session.value))) return
    void refresh().then(() => {
      if (active() && (session.value?.state === 'running' || signalReady(session.value))) problem.value = ''
    }).catch(failure)
  }
  function stopCountdown() {
    clearInterval(countdownTimer)
    countdown.value = 0
  }

  async function perform(action: RunAction) {
    if (!owner || busy.value || !active()) return false
    busy.value = true
    problem.value = ''
    stopCountdown()
    try {
      await reading?.catch(() => undefined)
      const id = action === 'prepare' ? newId() : session.value?.id
      if (!id || !active()) return false
      const scope = await owner
      await runHost.command({ owner: scope, id, action })
      if (!active()) {
        await detach(scope, id)
        return false
      }
      await refresh()
      if (action === 'prepare' && !shown() && status.value === 'locating') {
        await runHost.command({owner: scope, id, action: 'clear'})
        await refresh()
      }
      return true
    } catch (error) {
      failure(error)
      await refresh().catch(() => undefined)
      return false
    } finally {
      busy.value = false
    }
  }

  function start() {
    if (busy.value || countdown.value || !signalReady(session.value)) return
    const due = performance.now() + 3000
    countdown.value = 3
    countdownTimer = setInterval(() => {
      if (!watching() || !signalReady(session.value) || status.value !== 'locating') {
        stopCountdown()
        return
      }
      countdown.value = Math.max(0, Math.ceil((due - performance.now()) / 1000))
      if (!countdown.value) void perform('start')
    }, 100)
  }

  async function save(): Promise<string | undefined> {
    if (!owner || busy.value || !active()) return
    busy.value = true
    problem.value = ''
    try {
      const scope = await owner
      await reading
      await refresh()
      const current = session.value
      if (!active() || current?.state !== 'finished') return
      const id = current.id
      const summary = summarizeRun(current, metrics.value)
      await runHost.saveRoute({ owner: scope, id, data: packRoute(metrics.value.segments) })
      if (!active()) return
      // Retrying after an interrupted clear must not duplicate a saved entry.
      if (!client.get('run', id)) await client.saveMany([{ kind: 'run', id, data: summary }], user, generation)
      await runHost.command({ owner: scope, id, action: 'clear' })
      await refresh()
      return id
    } catch {
      if (active()) problem.value = '保存未完成，跑步数据仍保留在本机。请检查可用空间后重试。'
    } finally {
      busy.value = false
    }
  }

  async function discard() {
    if (!owner || !active() || busy.value) return
    if (status.value === 'paused' && !await perform('finish')) return
    const current = session.value
    if (!active() || current?.state !== 'finished') return
    // A previous save could have committed before the native clear failed.
    if (client.get('run', current.id)) return perform('clear')
    busy.value = true
    try {
      await runHost.deleteRoute({owner: await owner, id: current.id})
    } catch (error) {
      failure(error)
      return
    } finally {
      busy.value = false
    }
    return perform('clear')
  }

  async function route(id: string): Promise<Route> {
    if (!owner || !active()) return []
    const result = await runHost.loadRoute({ owner: await owner, id })
    return result.data && active() ? unpackRoute(result.data) : []
  }

  async function remove(id: string) {
    if (busy.value || !active()) return false
    busy.value = true
    try {
      if (owner) await runHost.deleteRoute({ owner: await owner, id })
      if (!active()) return false
      await client.remove('run', id)
      return true
    } finally {
      busy.value = false
    }
  }

  async function detach(scope: string, id?: string) {
    const { session: saved } = await runHost.snapshot({owner:scope, id, offset:points.length})
    if (saved && (!id || saved.id === id) && (saved.state === 'running' || saved.state === 'locating')) {
      await runHost.command({owner:scope, id:saved.id, action:saved.state === 'running' ? 'pause' : 'clear'})
    }
  }

  onMounted(() => {
    poll(true)
  })
  watch(status, state => {
    clearInterval(interval)
    clearTimeout(prepareTimeout)
    if (state === 'running' || state === 'locating') interval = setInterval(() => poll(), 1000)
    if (state === 'locating') {
      prepareTimeout = setTimeout(async () => {
        if (status.value !== 'locating' || busy.value || countdown.value) return
        const waiting = signalReady(session.value)
        if (await perform('clear')) problem.value = waiting ? '准备时间已到，请重新准备。' : errors.weak
      }, 60_000)
    }
  })
  watch([shown, foreground], ([visible, front]) => {
    if (!visible || !front) stopCountdown()
    if (!visible && status.value === 'locating') void perform('clear')
    if (visible && front) poll(true)
  })
  onBeforeUnmount(() => {
    alive = false
    stopCountdown()
    clearInterval(interval)
    clearTimeout(prepareTimeout)
    if (owner && !sameUser()) {
      const id = session.value?.id
      void owner.then(scope => detach(scope, id)).catch(() => undefined)
    }
  })

  const records = computed(() => [...client.list<RunSummary>('run')].sort((a,b) => b.data.startedAt - a.data.startedAt))
  return { available, ready, status, session, metrics, busy, problem, countdown, records,
    start, stopCountdown, perform, save, discard, remove, route, retry: () => { problem.value = ''; poll(true) } }
}
