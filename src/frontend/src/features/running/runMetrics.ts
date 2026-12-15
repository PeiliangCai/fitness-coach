export type RunPoint = {
  lat: number
  lon: number
  accuracy: number
  t: number
  segment: number
  speed?: number
}

export type RunSplit = { meters: number; durationMs: number }

export type RunMetrics = {
  distanceM: number
  splits: RunSplit[]
  segments: RunPoint[][]
  rejected: number
  gaps: number
  recentPaceMs?: number
}

type Position = Pick<RunPoint, 'lat' | 'lon'>
type RunEdge = { start: number; end: number; meters: number }

const RADIANS = Math.PI / 180
const EARTH_RADIUS_M = 6_371_008.8
const MAX_ACCURACY_M = 20
const MAX_FIX_GAP_MS = 6_000
const MAX_RUNNING_SPEED = 12.5
const SPIKE_SPEED = 6.5
const STILL_SPEED = 0.65
const PACE_WINDOW_MS = 20_000

function distance(a: Position, b: Position): number {
  const latitude = Math.sin((b.lat - a.lat) * RADIANS / 2)
  const longitude = Math.sin((b.lon - a.lon) * RADIANS / 2)
  const haversine = latitude ** 2 + longitude ** 2 * Math.cos(a.lat * RADIANS) * Math.cos(b.lat * RADIANS)
  return 2 * EARTH_RADIUS_M * Math.asin(Math.sqrt(Math.min(1, haversine)))
}

function wrapLongitude(longitude: number): number {
  return (longitude + 540) % 360 - 180
}

function continuous(a: RunPoint, b: RunPoint): boolean {
  return a.segment === b.segment && b.t - a.t <= MAX_FIX_GAP_MS
}

function plausible(a: RunPoint, b: RunPoint): boolean {
  return distance(a, b) <= MAX_RUNNING_SPEED * (b.t - a.t) / 1_000 + 3
}

function isSpike(a: RunPoint, b: RunPoint, c: RunPoint): boolean {
  if (b.t - a.t > 3_000 || c.t - b.t > 3_000 || !plausible(a, c)) return false
  const first = distance(a, b)
  const second = distance(b, c)
  return first > SPIKE_SPEED * (b.t - a.t) / 1_000 && second > SPIKE_SPEED * (c.t - b.t) / 1_000 &&
    first + second - distance(a, c) > Math.max(7, b.accuracy)
}

function positionAt(points: readonly RunPoint[], nearby: number, time: number): Position {
  let index = nearby
  while (index > 0 && points[index].t > time) index--
  while (index < points.length - 1 && points[index + 1].t <= time) index++
  const a = points[index]
  const b = points[index + 1]
  if (time <= a.t || !b) return a
  const fraction = (time - a.t) / (b.t - a.t)
  return {
    lat: a.lat + (b.lat - a.lat) * fraction,
    lon: wrapLongitude(a.lon + wrapLongitude(b.lon - a.lon) * fraction),
  }
}

function smooth(points: readonly RunPoint[]): RunPoint[] {
  return points.map((point, index) => {
    // A symmetric short window preserves speed on straight sections and limits corner cutting.
    const radius = Math.min(2_000, point.t - points[0].t, points[points.length - 1].t - point.t)
    if (radius < 500) return point
    const first = positionAt(points, index, point.t - radius)
    const before = positionAt(points, index, point.t - radius / 2)
    const after = positionAt(points, index, point.t + radius / 2)
    const last = positionAt(points, index, point.t + radius)
    const lonOffset = (position: Position) => wrapLongitude(position.lon - point.lon)
    return {
      ...point,
      lat: (first.lat + 2 * before.lat + 3 * point.lat + 2 * after.lat + last.lat) / 9,
      lon: wrapLongitude(point.lon + (lonOffset(first) + 2 * lonOffset(before) + 2 * lonOffset(after) + lonOffset(last)) / 9),
    }
  })
}

function speedOf(point: RunPoint): number | undefined {
  const speed = point.speed
  return typeof speed === 'number' && speed >= 0 && speed <= MAX_RUNNING_SPEED ? speed : undefined
}

function isMoving(points: readonly RunPoint[], index: number, meters: number): boolean {
  const from = points[index - 1]
  const to = points[index]
  const fromSpeed = speedOf(from)
  const toSpeed = speedOf(to)
  if (meters < 0.05 || (fromSpeed !== undefined && fromSpeed < STILL_SPEED && toSpeed !== undefined && toSpeed < STILL_SPEED)) {
    return false
  }
  if (Math.max(fromSpeed ?? 0, toSpeed ?? 0) >= 1.15) return true

  const middle = (from.t + to.t) / 2
  const firstTime = points[0].t
  const lastTime = points[points.length - 1].t
  const closeStart = Math.max(firstTime, Math.min(from.t, middle - 1_500))
  const closeEnd = Math.min(lastTime, Math.max(to.t, middle + 1_500))
  const left = positionAt(points, index - 1, closeStart)
  const right = positionAt(points, index, closeEnd)
  const center = positionAt(points, index, middle)
  const closeDisplacement = Math.max(distance(left, right), 2 * distance(left, center), 2 * distance(center, right))
  if (closeDisplacement < STILL_SPEED * (closeEnd - closeStart) / 1_000) return false

  const farLeft = positionAt(points, index - 1, Math.max(firstTime, middle - 4_000))
  const farRight = positionAt(points, index, Math.min(lastTime, middle + 4_000))
  const displacement = Math.max(distance(farLeft, farRight), distance(farLeft, center), distance(center, farRight))
  return displacement >= Math.max(2.5, 0.85 * (from.accuracy + to.accuracy) / 2)
}

function splitDistance(edges: readonly RunEdge[], elapsed: number): Pick<RunMetrics, 'distanceM' | 'splits'> {
  const splits: RunSplit[] = []
  let distanceM = 0
  let splitStart = 0
  let boundary = 1_000
  for (const edge of edges) {
    const endDistance = distanceM + edge.meters
    while (endDistance + 1e-7 >= boundary) {
      const fraction = Math.min(1, (boundary - distanceM) / edge.meters)
      const splitEnd = edge.start + fraction * (edge.end - edge.start)
      splits.push({ meters: 1_000, durationMs: splitEnd - splitStart })
      splitStart = splitEnd
      boundary += 1_000
    }
    distanceM = endDistance
  }

  const remainder = distanceM - (boundary - 1_000)
  if (remainder > 1e-7) {
    splits.push({ meters: remainder, durationMs: elapsed - splitStart })
  } else if (splits.length) {
    splits[splits.length - 1].durationMs += elapsed - splitStart
    distanceM = boundary - 1_000
  }
  return { distanceM, splits }
}

function recentPace(stretch: readonly RunPoint[], edges: readonly RunEdge[], elapsed: number): number | undefined {
  const last = stretch[stretch.length - 1]
  if (!last || elapsed - last.t > 4_000 || (speedOf(last) ?? STILL_SPEED) < STILL_SPEED) return undefined
  const start = Math.max(stretch[0].t, elapsed - PACE_WINDOW_MS)
  const duration = elapsed - start
  if (last.t - start < 8_000) return undefined

  const latestStart = elapsed - 5_000
  let meters = 0
  let latestMeters = 0
  for (let index = edges.length - 1; index >= 0; index--) {
    const edge = edges[index]
    if (edge.end <= start) break
    const rate = edge.meters / (edge.end - edge.start)
    meters += (edge.end - Math.max(edge.start, start)) * rate
    latestMeters += Math.max(0, edge.end - Math.max(edge.start, latestStart)) * rate
  }
  return meters >= duration * 0.0009 && latestMeters >= 4.5 ? duration * 1_000 / meters : undefined
}

export function runMetrics(points: readonly RunPoint[], elapsedMs: number): RunMetrics {
  const elapsed = Number.isFinite(elapsedMs) ? Math.max(0, elapsedMs) : 0
  const fixes: RunPoint[] = []
  let rejected = 0
  let lastPoint: RunPoint | undefined
  for (const point of points) {
    if (!Number.isFinite(point.t) || point.t < 0 || point.t > elapsed ||
        !Number.isSafeInteger(point.segment) || point.segment < 0 ||
        (lastPoint && (point.t < lastPoint.t || point.segment < lastPoint.segment ||
        (point.t === lastPoint.t && point.segment === lastPoint.segment)))) {
      rejected++
      continue
    }
    lastPoint = point
    if (!Number.isFinite(point.lat) || Math.abs(point.lat) > 90 ||
        !Number.isFinite(point.lon) || Math.abs(point.lon) > 180 ||
        !Number.isFinite(point.accuracy) || point.accuracy <= 0 || point.accuracy > MAX_ACCURACY_M) {
      rejected++
      continue
    }
    fixes.push(point)
  }

  const stretches: RunPoint[][] = []
  let active: RunPoint[] = []
  let gaps = 0
  for (let index = 0; index < fixes.length; index++) {
    const point = fixes[index]
    const previous = active[active.length - 1]
    const next = fixes[index + 1]
    const nextNearby = next && continuous(point, next)
    const previousNearby = previous && continuous(previous, point)
    if (previousNearby && nextNearby && continuous(previous, next) && isSpike(previous, point, next)) {
      rejected++
      continue
    }

    if (previousNearby && plausible(previous, point)) {
      active.push(point)
      continue
    }

    // Require support for a new location when the old one can still explain the next fix.
    if ((nextNearby && !plausible(point, next)) ||
        (previousNearby && (!nextNearby || (continuous(previous, next) && plausible(previous, next))))) {
      rejected++
      continue
    }
    if (previous?.segment === point.segment) gaps++
    active = [point]
    stretches.push(active)
  }

  const edges: RunEdge[] = []
  const segments: RunPoint[][] = []
  for (const stretch of stretches) {
    const filtered = smooth(stretch)
    let route: RunPoint[] | undefined
    for (let index = 1; index < filtered.length; index++) {
      const from = filtered[index - 1]
      const to = filtered[index]
      const meters = distance(from, to)
      if (!isMoving(filtered, index, meters)) {
        route = undefined
        continue
      }

      if (!route) {
        route = [from]
        segments.push(route)
      }
      route.push(to)
      edges.push({ start: from.t, end: to.t, meters })
    }
  }

  return {
    ...splitDistance(edges, elapsed),
    segments,
    rejected,
    gaps,
    recentPaceMs: active[0]?.segment === lastPoint?.segment ? recentPace(active, edges, elapsed) : undefined,
  }
}
