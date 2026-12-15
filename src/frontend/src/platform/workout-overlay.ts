import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core'

export type WorkoutOverlayPlatform = 'android' | 'ios'

export interface WorkoutOverlayOpen {
  workoutId: string
  ownerScope: string
}

export interface WorkoutOverlaySession extends WorkoutOverlayOpen {
  phase: 'set' | 'rest'
  exerciseName: string
  setNumber: number
  weightKg: number | null
  reps: number | null
  repsMin?: number
  repsMax?: number
  targetSets: number | null
  startedAt: number
  dueAt: number | null
}

export interface WorkoutOverlayStatus {
  supported: boolean
  granted: boolean
}

export interface WorkoutOverlayBridge {
  getStatus(): Promise<WorkoutOverlayStatus>
  requestPermission(): Promise<WorkoutOverlayStatus>
  sync(options: { session: WorkoutOverlaySession | null }): Promise<void>
  addListener(event: 'openWorkout', listener: (target: WorkoutOverlayOpen) => void): Promise<PluginListenerHandle>
  getPendingOpen(): Promise<WorkoutOverlayOpen | Record<string, never>>
}

export interface WorkoutOverlayHost {
  platform: WorkoutOverlayPlatform
  bridge: WorkoutOverlayBridge
}

const pluginName = 'FitnessWorkoutOverlay'
const platform = Capacitor.getPlatform()
export const nativeWorkoutOverlay: WorkoutOverlayHost | undefined = Capacitor.isNativePlatform() &&
  (platform === 'android' || platform === 'ios') && Capacitor.isPluginAvailable(pluginName)
  ? { platform, bridge: registerPlugin<WorkoutOverlayBridge>(pluginName) }
  : undefined

export function createWorkoutOverlaySync(bridge: Pick<WorkoutOverlayBridge, 'sync'>) {
  let owner: string | undefined
  let desired: WorkoutOverlaySession | null | undefined
  let desiredKey: string | undefined
  let appliedKey: string | undefined
  let clearBeforeNext = false
  let revision = 0
  let running = false

  async function flush() {
    if (running) return
    running = true
    try {
      while (true) {
        const next = clearBeforeNext ? null : desired
        const key = clearBeforeNext ? 'null' : desiredKey
        if (next === undefined) return
        if (appliedKey !== key) {
          const attempted = revision
          try {
            await bridge.sync({ session: next })
            appliedKey = key
          } catch {
            appliedKey = undefined
            if (attempted === revision) return
            continue
          }
        }
        if (next === null) clearBeforeNext = false
        if (appliedKey === desiredKey && !clearBeforeNext) return
      }
    } finally {
      running = false
    }
  }

  return function sync(ownerScope: string | undefined, session: WorkoutOverlaySession | null, clear = false) {
    const key = JSON.stringify(session)
    // A queued snapshot cannot skip an account change or an explicit switch-off.
    if (clear || (owner && owner !== ownerScope)) clearBeforeNext = true
    if (clear || owner !== ownerScope || desiredKey !== key) revision += 1
    owner = ownerScope
    desired = session
    desiredKey = key
    return flush()
  }
}
