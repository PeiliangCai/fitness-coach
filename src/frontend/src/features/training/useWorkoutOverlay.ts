import { nextTick, reactive, shallowReadonly, watch } from 'vue'
import type { PluginListenerHandle } from '@capacitor/core'
import { createWorkoutOverlaySync, type WorkoutOverlayHost, type WorkoutOverlayOpen, type WorkoutOverlayStatus } from '../../platform/workout-overlay'
import { currentWorkoutOverlay, type WorkoutOverlayRecord } from './workoutOverlay'
import { currentTraining } from './workout'

interface Options {
  host?: WorkoutOverlayHost
  ready: () => boolean
  ownerScope: () => string | undefined
  preference: () => boolean | undefined
  savePreference: (scope: string, enabled: boolean, fromIntro: boolean) => Promise<void>
  workouts: () => readonly WorkoutOverlayRecord[]
  isWorkoutOpen: (id: string) => boolean
  openWorkout: (id: string) => void
}

export function useWorkoutOverlay(options: Options) {
  const bridge = options.host?.bridge
  const sync = bridge && createWorkoutOverlaySync(bridge)
  const state = reactive({
    platform: options.host?.platform,
    statusKnown: false,
    supported: false,
    granted: false,
    enabled: false,
    hasPreference: false,
    saving: false,
    requesting: false,
    error: '',
  })
  let started = false
  let closed = false
  let owner: string | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  let openListener: PluginListenerHandle | undefined
  let readPendingOpen = false
  let liveOpens = 0
  let pendingOpen: WorkoutOverlayOpen | undefined
  let opening = false
  let permissionRevision = 0
  let refreshAfterPermission = false
  let statusCheck: { revision: number; request: Promise<void> } | undefined

  async function openWhenReady() {
    if (closed || opening || !options.ready() || !pendingOpen) return
    opening = true
    try {
      await nextTick()
      const target = pendingOpen
      pendingOpen = undefined
      const scope = options.ownerScope()
      if (closed || !target || !scope || scope !== target.ownerScope || !state.enabled || !options.ready()) return
      const current = currentWorkoutOverlay(options.workouts(), scope, Date.now())
      if (current?.session.workoutId === target.workoutId && !options.isWorkoutOpen(target.workoutId)) {
        options.openWorkout(target.workoutId)
        await nextTick()
      }
    } finally {
      opening = false
      if (pendingOpen) void openWhenReady()
    }
  }

  function receiveOpen(target: WorkoutOverlayOpen | Record<string, never>) {
    if (closed || typeof target?.workoutId !== 'string' || !target.workoutId
      || typeof target.ownerScope !== 'string' || !target.ownerScope) return
    pendingOpen = { workoutId: target.workoutId, ownerScope: target.ownerScope }
    void openWhenReady()
  }

  function reconcile() {
    if (closed || !started || !options.ready()) return
    const scope = options.ownerScope()
    if (owner !== scope) {
      owner = scope
      state.error = ''
    }
    const saved = scope ? options.preference() : undefined
    state.enabled = saved === true
    state.hasPreference = saved !== undefined
    void openWhenReady()
    clearTimeout(deadline)
    // Clearing native state can also discard its cold-launch route.
    if (!readPendingOpen || !state.supported) return
    const now = Date.now()
    const workouts = scope && state.enabled && state.granted && !state.requesting && !state.saving ? options.workouts() : []
    const next = scope ? currentWorkoutOverlay(workouts, scope, now) : undefined
    const startsAt = currentTraining(workouts, now)?.startedAt
    const refreshAt = startsAt !== undefined && startsAt > now ? startsAt : next?.expiresAt
    if (refreshAt !== undefined) deadline = setTimeout(reconcile, Math.min(refreshAt - now, 2_147_483_647))
    void sync?.(scope, next?.session ?? null)
  }

  function publishStatus(status: WorkoutOverlayStatus) {
    if (typeof status?.supported !== 'boolean' || typeof status.granted !== 'boolean') return
    state.statusKnown = true
    state.supported = status.supported
    state.granted = status.supported && status.granted
    reconcile()
  }

  async function refresh(): Promise<void> {
    if (!bridge || !started || closed) return
    if (state.requesting) {
      refreshAfterPermission = true
      return
    }
    const revision = permissionRevision
    if (statusCheck?.revision === revision) return statusCheck.request
    const request = bridge.getStatus().then((status) => {
      if (!closed && revision === permissionRevision) publishStatus(status)
    }).catch(() => {
      reconcile()
    }).finally(() => {
      if (statusCheck?.revision === revision) statusCheck = undefined
    })
    statusCheck = { revision, request }
    return request
  }

  async function requestPermission(explicitEnable = false) {
    if (!bridge || !owner || !state.supported || !state.enabled || state.requesting || (state.granted && !explicitEnable)) return
    const scope = owner
    permissionRevision += 1
    state.requesting = true
    state.error = ''
    try {
      const status = await bridge.requestPermission()
      if (!closed) publishStatus(status)
    } catch {
      if (owner === scope) state.error = '无法打开系统设置，请稍后重试。'
    } finally {
      state.requesting = false
      reconcile()
      if (refreshAfterPermission) {
        refreshAfterPermission = false
        void refresh()
      }
    }
  }

  async function setEnabled(enable: boolean, fromIntro = false) {
    reconcile()
    const scope = owner
    if (!scope || !state.supported || state.saving || state.requesting || closed) return
    state.error = ''
    state.saving = true
    try {
      await options.savePreference(scope, enable, fromIntro)
    } catch {
      if (owner === scope) state.error = '无法保存此设备上的开关设置。'
      return
    } finally {
      state.saving = false
    }
    if (closed || scope !== options.ownerScope()) return
    state.enabled = enable
    state.hasPreference = true
    if (enable) await requestPermission(true)
    else {
      if (readPendingOpen) void sync?.(scope, null, true)
      reconcile()
    }
  }

  function toggle() {
    reconcile()
    return setEnabled(!state.enabled)
  }

  async function start() {
    if (!bridge || started || closed) return
    started = true
    void refresh()
    try {
      const listener = await bridge.addListener('openWorkout', (target) => {
        liveOpens += 1
        receiveOpen(target)
      })
      if (closed) await listener.remove()
      else openListener = listener
    } catch { /* The one-time route remains available. */ }
    if (closed) return

    const observed = liveOpens
    try {
      const target = await bridge.getPendingOpen()
      if (liveOpens === observed) receiveOpen(target)
    } catch { /* Older native hosts may lack the route. */ }
    readPendingOpen = true
    reconcile()
  }

  const stopWatching = bridge ? watch([options.ready, options.ownerScope, options.workouts, options.preference], reconcile) : undefined
  function stop() {
    closed = true
    clearTimeout(deadline)
    stopWatching?.()
    void openListener?.remove().catch(() => undefined)
  }

  return { state: shallowReadonly(state), start, stop, refresh, setEnabled, toggle, requestPermission }
}

export type WorkoutOverlayControl = Pick<ReturnType<typeof useWorkoutOverlay>, 'state' | 'setEnabled' | 'toggle' | 'requestPermission'>
