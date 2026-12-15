import assert from 'node:assert/strict'
import test from 'node:test'
import { layoutRunRoute, RUN_ROUTE_HEIGHT, RUN_ROUTE_WIDTH } from '../src/features/running/runRoute'

function point(lat: number, lon: number) {
  return { lat, lon }
}

function pathPoints(path: string): [number, number][] {
  const values = (path.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number)
  const points: [number, number][] = []
  for (let index = 0; index < values.length; index += 2) points.push([values[index], values[index + 1]])
  return points
}

test('local east and north distances use the same scale and north is up', () => {
  const result = layoutRunRoute([[point(59.9995, 10), point(59.9995, 10.002), point(60.0005, 10.002)]])
  assert.ok(result)
  const [start, corner, end] = pathPoints(result.path)
  assert.equal(start[1], corner[1])
  assert.equal(corner[0], end[0])
  assert.ok(corner[0] > start[0] && end[1] < corner[1])
  assert.ok(Math.abs((corner[0] - start[0]) - (corner[1] - end[1])) < 0.2)
  assert.ok(result.gridDistance > 30 && result.gridDistance < 95)
  assert.match(result.grid, /V220/)
  assert.match(result.grid, /H420/)
})

test('the antimeridian wraps without bridging discontinuous tracks', () => {
  const result = layoutRunRoute([
    [point(0, 179.999), point(0, -179.999)],
    [],
    [point(0.002, -179.998), point(0.002, -179.996)],
  ])
  const equivalent = layoutRunRoute([
    [point(0, -0.001), point(0, 0.001)],
    [point(0.002, 0.002), point(0.002, 0.004)],
  ])
  assert.ok(result && equivalent)
  assert.equal(result.path, equivalent.path)
  assert.equal(result.path.match(/M/g)?.length, 2)
  const [first, second, third, fourth] = pathPoints(result.path)
  assert.ok(first[0] < second[0] && second[0] < third[0] && third[0] < fourth[0])
})

test('coincident fixes and closed loops keep both markers visible on their anchors', () => {
  const origin = point(0, 0)
  const isolated = layoutRunRoute([[origin, origin, origin]])
  const loop = layoutRunRoute([[origin, point(0.002, 0.002), point(0.002, 0), origin]])
  assert.ok(isolated && loop)
  assert.equal(isolated.path, '')
  assert.deepEqual(isolated.dots, [{ x: 210, y: 103.5 }])
  assert.equal(pathPoints(loop.path).length, 4)
  for (const result of [isolated, loop]) {
    assert.deepEqual(result.start.anchor, result.end.anchor)
    assert.ok(result.end.position.x - result.start.position.x >= 22)
    assert.ok(result.start.position.x < result.start.anchor.x && result.end.position.x > result.end.anchor.x)
  }
})

test('extremely narrow routes fit without stretching and distant endpoints stay anchored', () => {
  const result = layoutRunRoute([[point(0, 0), point(0.2, 0.000001), point(0.4, 0)]])
  assert.ok(result)
  const [first, middle, end] = pathPoints(result.path)
  assert.equal(first[0], middle[0])
  assert.equal(middle[0], end[0])
  assert.ok(first[1] - end[1] > 100)
  assert.deepEqual(result.start.position, result.start.anchor)
  assert.deepEqual(result.end.position, result.end.anchor)
  assert.ok(pathPoints(result.path).every(([x, y]) => x > 0 && x < RUN_ROUTE_WIDTH && y > 0 && y < RUN_ROUTE_HEIGHT))
})

test('long routes retain their endpoints and a sharp bend with a bounded path', () => {
  const long = Array.from({ length: 12_501 }, (_, index) => point(index === 2_783 ? 0.003 : 0, index / 1_000_000))
  const result = layoutRunRoute([long, [point(0, 0.013), point(0, 0.014)]])
  assert.ok(result)
  const tracks = result.path.split(' M').map(pathPoints)
  assert.equal(tracks.length, 2)
  assert.equal(tracks[0].length, 1_602)
  assert.equal(tracks[1].length, 2)
  const [startX, startY] = tracks[0][0]
  const [endX, endY] = tracks[1][1]
  assert.ok(Math.abs(startX - result.start.anchor.x) < 0.06 && Math.abs(startY - result.start.anchor.y) < 0.06)
  assert.ok(Math.abs(endX - result.end.anchor.x) < 0.06 && Math.abs(endY - result.end.anchor.y) < 0.06)
  assert.ok(tracks[0].some(([, y]) => y < 65))
})

test('invalid fixes split their path and all invalid input has no geometry', () => {
  const invalid = point(Number.NaN, 180)
  assert.equal(layoutRunRoute([[invalid, point(100, 0)]]), undefined)
  const result = layoutRunRoute([[point(0, 0), point(0.001, 0.002), invalid, point(0.002, 0.001), point(0.003, 0.003)]])
  assert.ok(result)
  assert.equal(result.path.match(/M/g)?.length, 2)
})
