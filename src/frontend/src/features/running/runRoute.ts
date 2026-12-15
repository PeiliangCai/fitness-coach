export type RunRouteCoordinate = { readonly lat: number; readonly lon: number }

type Point = { x: number; y: number }
type Marker = { position: Point; anchor: Point }

export const RUN_ROUTE_WIDTH = 420
export const RUN_ROUTE_HEIGHT = 220
const FRAME = { left: 24, right: 396, top: 47, bottom: 160 }
const METERS_PER_DEGREE = 6_371_008.8 * Math.PI / 180
const ROUTE_DETAIL_LIMIT = 1_600

function pointText({ x, y }: Point): string {
  return `${x.toFixed(1)} ${y.toFixed(1)}`
}

// Keep the largest triangle in each bucket so a long route retains visible bends.
function sampleRoute(points: readonly Point[], limit: number): readonly Point[] {
  if (points.length <= limit) return points
  const result = [points[0]]
  const last = points.length - 1
  const width = (last - 1) / (limit - 2)
  for (let bucket = 0; bucket < limit - 2; bucket++) {
    const start = 1 + Math.floor(bucket * width)
    const end = bucket === limit - 3 ? last : 1 + Math.floor((bucket + 1) * width)
    const nextEnd = Math.min(points.length, 1 + Math.floor((bucket + 2) * width))
    const next = { x: 0, y: 0 }
    for (let index = end; index < nextEnd; index++) {
      next.x += points[index].x
      next.y += points[index].y
    }
    next.x /= nextEnd - end
    next.y /= nextEnd - end

    const previous = result[result.length - 1]
    let largestArea = -1
    let selected = points[start]
    for (let index = start; index < end; index++) {
      const point = points[index]
      const area = Math.abs((point.x - previous.x) * (next.y - previous.y) - (point.y - previous.y) * (next.x - previous.x))
      if (area > largestArea) {
        largestArea = area
        selected = point
      }
    }
    result.push(selected)
  }
  result.push(points[last])
  return result
}

function makeGrid(spacing: number, include: (index: number) => boolean): string {
  const axis = (length: number, path: (position: number) => string) => {
    const middle = length / 2
    const extent = Math.floor(middle / spacing)
    const lines: string[] = []
    for (let index = -extent; index <= extent; index++) {
      if (include(index)) lines.push(path(middle + index * spacing))
    }
    return lines.join(' ')
  }
  return `${axis(RUN_ROUTE_WIDTH, (x) => `M${x.toFixed(1)} 0V${RUN_ROUTE_HEIGHT}`)} ${axis(RUN_ROUTE_HEIGHT, (y) => `M0 ${y.toFixed(1)}H${RUN_ROUTE_WIDTH}`)}`
}

function gridStep(targetMeters: number): number {
  const power = 10 ** Math.floor(Math.log10(targetMeters))
  const fraction = targetMeters / power
  if (fraction < Math.sqrt(2)) return power
  if (fraction < Math.sqrt(10)) return 2 * power
  if (fraction < Math.sqrt(50)) return 5 * power
  return 10 * power
}

function endpointMarkers(start: Point, end: Point): { start: Marker; end: Marker } {
  const separation = 22
  const direction = start.x <= end.x ? 1 : -1
  const shift = Math.hypot(end.x - start.x, end.y - start.y) < separation
    ? (separation - Math.abs(end.x - start.x)) / 2 * direction
    : 0
  return {
    start: { anchor: start, position: { x: start.x - shift, y: start.y } },
    end: { anchor: end, position: { x: end.x + shift, y: end.y } },
  }
}

export function layoutRunRoute(segments: readonly (readonly RunRouteCoordinate[])[]) {
  const tracks: Point[][] = []
  let unwrapped = 0
  let lastLongitude: number | undefined
  let west = Infinity
  let east = -Infinity
  let south = Infinity
  let north = -Infinity
  let extraPoints = 0
  for (const segment of segments) {
    let track: Point[] | undefined
    for (const { lat, lon } of segment) {
      if (!Number.isFinite(lat) || Math.abs(lat) > 90 || !Number.isFinite(lon) || Math.abs(lon) > 180) {
        track = undefined
        continue
      }
      if (!track) {
        track = []
        tracks.push(track)
      }
      if (lastLongitude !== undefined) unwrapped += (lon - lastLongitude + 540) % 360 - 180
      lastLongitude = lon
      track.push({ x: unwrapped, y: lat })
      if (track.length > 2) extraPoints++
      west = Math.min(west, unwrapped)
      east = Math.max(east, unwrapped)
      south = Math.min(south, lat)
      north = Math.max(north, lat)
    }
  }
  if (!tracks.length) return undefined

  const centerLatitude = (south + north) / 2
  const eastMeters = METERS_PER_DEGREE * Math.cos(centerLatitude * Math.PI / 180)
  const scale = Math.min(
    (FRAME.right - FRAME.left) / Math.max(20, (east - west) * eastMeters),
    (FRAME.bottom - FRAME.top) / Math.max(20, (north - south) * METERS_PER_DEGREE),
  )
  const center = { x: (FRAME.left + FRAME.right) / 2, y: (FRAME.top + FRAME.bottom) / 2 }
  const centerLongitude = (west + east) / 2
  const project = ({ x, y }: Point): Point => ({
    x: center.x + (x - centerLongitude) * eastMeters * scale,
    y: center.y - (y - centerLatitude) * METERS_PER_DEGREE * scale,
  })

  const dots: Point[] = []
  const routes: string[] = []
  for (const track of tracks) {
    const first = project(track[0])
    if (track.every((point) => point.x === track[0].x && point.y === track[0].y)) {
      dots.push(first)
      continue
    }
    const reduced = extraPoints > ROUTE_DETAIL_LIMIT && track.length > 2
      ? sampleRoute(track, 2 + Math.ceil((track.length - 2) * ROUTE_DETAIL_LIMIT / extraPoints))
      : track
    routes.push(`M${pointText(first)}L${reduced.slice(1).map((point) => pointText(project(point))).join(' ')}`)
  }

  const lastTrack = tracks[tracks.length - 1]
  const markers = endpointMarkers(project(tracks[0][0]), project(lastTrack[lastTrack.length - 1]))
  const gridMeters = gridStep(56 / scale)
  const gridDistance = gridMeters * scale
  return {
    path: routes.join(' '),
    dots,
    ...markers,
    grid: makeGrid(gridDistance, () => true),
    minorGrid: makeGrid(gridDistance / 2, (index) => index % 2 !== 0),
    scaleMeters: gridMeters,
    gridDistance,
  }
}
