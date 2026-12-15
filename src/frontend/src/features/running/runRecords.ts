import type { RunSession } from '../../platform/run'
import { localDate } from '../records/localDate'
import type { RunMetrics, RunSplit } from './runMetrics'

export type Route = { lat: number; lon: number }[][]
export interface RunSummary {
  date: string
  startedAt: number
  endedAt: number
  durationMs: number
  distanceM: number
  gaps: number
  splits: RunSplit[]
}

export function signalReady(session?: RunSession) {
  return !!session && typeof session.accuracy === 'number' && session.accuracy > 0 && session.accuracy <= 20
    && typeof session.fixAgeMs === 'number' && session.fixAgeMs >= 0 && session.fixAgeMs <= 5000
}

// Keep an explicit whitelist so route points, sensors and native IDs cannot enter the sync queue.
export function summarizeRun(session: RunSession, metrics: RunMetrics): RunSummary {
  if (session.state !== 'finished' || !session.startedAt || !session.endedAt ||
    !(session.elapsedMs >= 1) || !(metrics.distanceM > 0) || !metrics.splits.length) throw new Error('missing data')
  const durationMs = Math.round(session.elapsedMs)
  let boundary = 0
  let previous = 0
  const splits = metrics.splits.map(({ meters, durationMs: time }, index) => {
    boundary += time
    const end = index === metrics.splits.length - 1 ? durationMs : Math.round(boundary)
    const split = { meters, durationMs: end - previous }
    previous = end
    return split
  })
  return {
    date: localDate(new Date(session.startedAt)), startedAt: session.startedAt, endedAt: session.endedAt,
    distanceM: metrics.distanceM, durationMs, gaps: metrics.gaps, splits,
  }
}

export function packRoute(segments: Route) {
  return JSON.stringify(segments.map(segment => segment.map(({ lat, lon }) => [Math.round(lat * 1e6), Math.round(lon * 1e6)])))
}

export function unpackRoute(data: string): Route {
  const segments: unknown = JSON.parse(data)
  if (!Array.isArray(segments)) throw new Error('invalid route')
  return segments.map(segment => {
    if (!Array.isArray(segment) || segment.length < 2) throw new Error('invalid segment')
    return segment.map(point => {
      if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isSafeInteger) ||
        Math.abs(point[0]) > 90e6 || Math.abs(point[1]) > 180e6) throw new Error('invalid position')
      return { lat: point[0] / 1e6, lon: point[1] / 1e6 }
    })
  })
}

export const runKm = (meters: number) => (meters / 1000).toFixed(2)
export function formatRunDistance(meters: number): { amount: string; unit: '米' | '公里' } {
  if (meters >= 1_000) return { amount: runKm(meters), unit: '公里' }
  if (meters > 0 && meters < 1) return { amount: '<1', unit: '米' }
  return { amount: String(Math.min(999, Math.round(meters))), unit: '米' }
}

const two = (n: number) => String(n).padStart(2, '0')
export function runTime(ms: number) {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(two).join(':')
}
export function runPace(durationMs?: number, meters = 1000) {
  if (!durationMs || meters < 1) return '–′––″'
  const secs = Math.round(durationMs / meters)
  return secs > 0 && secs < 6000 ? Math.floor(secs / 60) + '′' + two(secs % 60) + '″' : '–′––″'
}
export function timeLabel(ms: number) {
  const d = new Date(ms)
  return two(d.getHours()) + ':' + two(d.getMinutes())
}
