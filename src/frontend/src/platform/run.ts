import { Capacitor, registerPlugin } from '@capacitor/core'
import type { RunPoint } from '../features/running/runMetrics'

export interface RunSession {
  id: string
  state: 'locating' | 'running' | 'paused' | 'finished'
  startedAt?: number
  endedAt?: number
  elapsedMs: number
  accuracy?: number
  fixAgeMs?: number
  interrupted?: boolean
}

export type RunAction = 'prepare' | 'start' | 'pause' | 'resume' | 'finish' | 'clear'
export type MusicApp = 'kugou' | 'qq' | 'netease' | 'kuwo' | 'apple'
interface RunKey { owner: string; id: string }
export interface RunPlugin {
  snapshot(query: { owner: string; offset?: number; id?: string }): Promise<{
    session?: RunSession; points: RunPoint[]; offset: number; total: number
  }>
  command(options: RunKey & { action: RunAction }): Promise<void>
  saveRoute(options: RunKey & { data: string }): Promise<void>
  loadRoute(options: RunKey): Promise<{ data?: string }>
  deleteRoute(options: RunKey): Promise<void>
  openMusicApp(options: { app: MusicApp }): Promise<void>
}

export const runHost = registerPlugin<RunPlugin>('FitnessRun')
export const canTrackRun = () => Capacitor.isPluginAvailable('FitnessRun')

// Avoid storing the phone, token or a raw account identifier in local route filenames.
export async function runOwner(scope: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('running/' + scope))
  return Array.from(new Uint8Array(hash), b => b.toString(16).padStart(2, '0')).join('')
}
