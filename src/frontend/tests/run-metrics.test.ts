import assert from 'node:assert/strict'
import test from 'node:test'
import { runMetrics } from '../src/features/running/runMetrics'
import type { RunMetrics, RunPoint } from '../src/features/running/runMetrics'

const degrees = 180 / Math.PI
const equatorMetersPerDegree = 6_378_137 / degrees
const meridianMetersPerDegree = 6_335_439.327 / degrees

function fix(east: number, north: number, t: number, extras: Partial<RunPoint> = {}): RunPoint {
  return { lon: east / equatorMetersPerDegree, lat: north / meridianMetersPerDegree, accuracy: 4, t, segment: 0, ...extras }
}

function within(actual: number, expected: number, tolerance: number): void {
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${actual} to be within ${tolerance} of ${expected}`)
}

function checkSplits(result: RunMetrics, elapsed: number): void {
  within(result.splits.reduce((total, split) => total + split.meters, 0), result.distanceM, 1e-7)
  within(result.splits.reduce((total, split) => total + split.durationMs, 0), elapsed, 1e-7)
  assert.ok(result.splits.every(({ meters, durationMs }) => meters > 0 && meters <= 1_000 && durationMs >= 0))
  assert.ok(result.splits.slice(0, -1).every(({ meters }) => meters === 1_000))
}

function noise(seed: number): () => number {
  return () => {
    seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0
    return seed / 0x1_0000_0000 * 2 - 1
  }
}

test('a noisy 2.4 km straight run keeps the final partial split and a recent pace', () => {
  const random = noise(53)
  const points = Array.from({ length: 601 }, (_, index) => fix(
    index * 4 + random() * 2.5, random() * 2.5, index * 1_000,
  ))
  const result = runMetrics(points, 600_000)
  within(result.distanceM, 2_400, 30)
  assert.equal(result.splits.length, 3)
  within(result.splits[0].durationMs, 250_000, 3_500)
  within(result.splits[1].durationMs, 250_000, 3_500)
  within(result.recentPaceMs ?? 0, 250_000, 13_000)
  checkSplits(result, 600_000)
})

function stadium(distance: number): [number, number] {
  const radius = 36.5
  const straight = (400 - 2 * Math.PI * radius) / 2
  const arc = Math.PI * radius
  let remaining = distance % 400
  if (remaining < straight) return [remaining, 0]
  remaining -= straight
  if (remaining < arc) return [straight + radius * Math.sin(remaining / radius), radius * (1 - Math.cos(remaining / radius))]
  remaining -= arc
  if (remaining < straight) return [straight - remaining, radius * 2]
  remaining -= straight
  return [-radius * Math.sin(remaining / radius), radius * (1 + Math.cos(remaining / radius))]
}

test('three 400 m track laps preserve the curved sections', () => {
  const random = noise(400)
  const points = Array.from({ length: 361 }, (_, index) => {
    const [east, north] = stadium(index * 400 / 120)
    return fix(east + random() * 1.5, north + random() * 1.5, index * 1_000)
  })
  const result = runMetrics(points, 360_000)
  within(result.distanceM, 1_200, 18)
  assert.equal(result.segments.length, 1)
  assert.equal(result.rejected, 0)
  assert.equal(result.gaps, 0)
  within(result.recentPaceMs ?? 0, 300_000, 15_000)
  checkSplits(result, 360_000)
})

test('stationary jitter stays out of the route even when device speed is missing', () => {
  const random = noise(14)
  const points = Array.from({ length: 301 }, (_, index) => fix(
    5 * Math.sin(index / 24) + random() * 2,
    3 * Math.cos(index / 26) + random() * 2,
    index * 1_000,
    { accuracy: 7 },
  ))
  const result = runMetrics(points, 300_000)
  assert.equal(result.distanceM, 0)
  assert.deepEqual(result.segments, [])
  assert.deepEqual(result.splits, [])
  assert.equal(result.recentPaceMs, undefined)
})

test('isolated jumps are discarded and a plausible new location reconnects without a bridge', () => {
  const points = Array.from({ length: 31 }, (_, index) => fix(
    index * 3 + (index >= 18 ? 150 : 0), index === 6 ? 10 : index === 10 ? 60 : 0, index * 1_000,
  ))
  const result = runMetrics(points, 30_000)
  within(result.distanceM, 87, 0.15)
  assert.equal(result.rejected, 2)
  assert.equal(result.gaps, 1)
  assert.deepEqual(result.segments.map((segment) => [segment[0].t, segment.at(-1)?.t]), [[0, 17_000], [18_000, 30_000]])
  within(result.recentPaceMs ?? 0, 1_000_000 / 3, 600)
  checkSplits(result, 30_000)
})

test('weak fixes, duplicate or backward time, and a long GPS gap cannot add distance', () => {
  const points = Array.from({ length: 31 }, (_, index) => fix(
    index * 3, 0, index * 1_000, { accuracy: index > 10 && index < 20 ? 50 : 4 },
  ))
  points.splice(5, 0, fix(90, 90, 4_000), fix(90, 90, 3_000))
  const result = runMetrics(points, 31_000)
  within(result.distanceM, 60, 0.1)
  assert.equal(result.rejected, 11)
  assert.equal(result.gaps, 1)
  assert.equal(result.segments.length, 2)
  checkSplits(result, 31_000)
  assert.equal(runMetrics(points, 35_000).recentPaceMs, undefined)
})

test('a short weak interval can be bridged if its surrounding fixes agree', () => {
  const points = Array.from({ length: 21 }, (_, index) => fix(index * 3, 0, index * 1_000, {
    accuracy: index === 8 || index === 9 ? 50 : 4,
  }))
  const result = runMetrics(points, 20_000)
  within(result.distanceM, 60, 0.1)
  assert.equal(result.rejected, 2)
  assert.equal(result.gaps, 0)
  assert.equal(result.segments.length, 1)
})

test('an explicit pause never links positions and split time follows the active clock', () => {
  const points = [
    ...Array.from({ length: 151 }, (_, index) => fix(index * 4, 0, index * 1_000)),
    ...Array.from({ length: 151 }, (_, index) => fix(2_000 + index * 4, 0, 155_000 + index * 1_000, { segment: 1 })),
  ]
  const result = runMetrics(points, 308_000)
  within(result.distanceM, 1_200, 1.4)
  assert.equal(result.gaps, 0)
  assert.equal(result.segments.length, 2)
  within(result.splits[0].durationMs, 255_000, 300)
  checkSplits(result, 308_000)

  const still = [...points, ...Array.from({ length: 20 }, (_, index) => fix(
    2_600 + 2 * Math.sin(index), 0, 306_000 + index * 1_000, { segment: 1, speed: 0.05 },
  ))]
  assert.equal(runMetrics(still, 325_000).recentPaceMs, undefined)
})

test('a new segment with weak fixes hides pace from before the pause', () => {
  const points = Array.from({ length: 21 }, (_, index) => fix(index * 3, 0, index * 1_000))
  const previousPace = runMetrics(points, 20_000).recentPaceMs
  assert.ok(previousPace)
  points.push(fix(60, 10, 20_000, { segment: 1, accuracy: 50 }))
  assert.equal(runMetrics(points, 20_000).recentPaceMs, undefined)
  points.push(fix(60, 10, 21_000, { segment: 1 }))
  assert.equal(runMetrics(points, 21_000).recentPaceMs, undefined)
})

test('longitude wrapping keeps a short route across the date line', () => {
  const points = Array.from({ length: 21 }, (_, index) => {
    const longitude = 179.9998 + index * 3 / equatorMetersPerDegree
    return fix(0, 0, index * 1_000, { lon: longitude > 180 ? longitude - 360 : longitude })
  })
  const result = runMetrics(points, 20_000)
  within(result.distanceM, 60, 0.1)
  assert.equal(result.segments.length, 1)
  assert.ok(result.segments[0].every(({ lon }) => Math.abs(lon) > 179.999))
  assert.equal(result.gaps, 0)
  checkSplits(result, 20_000)
})
