export const launchMarkSize = 288

type Point = { x: number; y: number; z: number }
type Brush = 'face' | 'bevel' | 'side'
type Face = { points: Point[]; brush: Brush }
type Pose = { time: number; yaw: number; pitch: number; roll: number; scale: number; lift: number }

const poses: Pose[] = [
  { time: 0, yaw: -.55, pitch: .24, roll: -.04, scale: .9, lift: 3 },
  { time: .47, yaw: .24, pitch: -.17, roll: .055, scale: 1.04, lift: -6 },
  { time: .78, yaw: -.18, pitch: .14, roll: -.02, scale: .986, lift: 1 },
  { time: 1, yaw: -.09, pitch: .08, roll: 0, scale: 1, lift: 0 },
]

// The three capsules use the same centers and lean as the launcher mark.
const bars = [
  { bottom: [-42, 35], top: [-36, 11] },
  { bottom: [-10, 35], top: [0, -9] },
  { bottom: [24, 35], top: [38, -29] },
]
const depth = 18
const radius = 9.6
const bevel = 2.6
const cameraDistance = 480

function ring(bar: typeof bars[number], r: number, z: number): Point[] {
  const [bx, by] = bar.bottom
  const [tx, ty] = bar.top
  const tilt = Math.atan2(ty - by, tx - bx)
  const contour: Point[] = []
  for (const [x, y, start] of [[tx, ty, tilt - Math.PI / 2], [bx, by, tilt + Math.PI / 2]]) {
    for (let step = 0; step <= 10; step += 1) {
      const angle = start + step * Math.PI / 10
      contour.push({ x: x + r * Math.cos(angle), y: y + r * Math.sin(angle), z })
    }
  }
  return contour
}

const volumes = bars.map((bar) => {
  const rings = [
    ring(bar, radius - bevel, depth / 2),
    ring(bar, radius, depth / 2 - bevel),
    ring(bar, radius, -depth / 2 + bevel),
    ring(bar, radius - bevel, -depth / 2),
  ]
  const faces: Face[] = [{ points: rings[0], brush: 'face' }]
  for (let layer = 0; layer < rings.length - 1; layer += 1) {
    const front = rings[layer]
    const back = rings[layer + 1]
    for (let index = 0; index < front.length; index += 1) {
      const next = (index + 1) % front.length
      faces.push({
        points: [front[next], front[index], back[index], back[next]],
        brush: layer === 1 ? 'side' : 'bevel',
      })
    }
  }
  faces.push({ points: [...rings[3]].reverse(), brush: 'side' })
  return { faces, shadow: rings[2] }
})

function poseAt(progress: number): Pose {
  const end = poses.findIndex(({ time }) => time >= progress)
  if (end <= 0) return end === 0 ? poses[0] : poses[poses.length - 1]
  const from = poses[end - 1]
  const to = poses[end]
  const position = (progress - from.time) / (to.time - from.time)
  const ease = position * position * (3 - 2 * position)
  const blend = (left: number, right: number) => left + (right - left) * ease
  return {
    time: progress,
    yaw: blend(from.yaw, to.yaw), pitch: blend(from.pitch, to.pitch), roll: blend(from.roll, to.roll),
    scale: blend(from.scale, to.scale), lift: blend(from.lift, to.lift),
  }
}

function camera(pose: Pose) {
  const cy = Math.cos(pose.yaw)
  const sy = Math.sin(pose.yaw)
  const cx = Math.cos(pose.pitch)
  const sx = Math.sin(pose.pitch)
  const cz = Math.cos(pose.roll)
  const sz = Math.sin(pose.roll)
  return ({ x, y, z }: Point): Point => {
    const yawX = x * cy + z * sy
    const yawZ = -x * sy + z * cy
    const pitchY = y * cx - yawZ * sx
    return {
      x: (yawX * cz - pitchY * sz) * pose.scale,
      y: (yawX * sz + pitchY * cz) * pose.scale + pose.lift,
      z: y * sx + yawZ * cx,
    }
  }
}

function normalOf([a, b, c]: Point[]): Point {
  const ax = b.x - a.x
  const ay = b.y - a.y
  const az = b.z - a.z
  const bx = c.x - a.x
  const by = c.y - a.y
  const bz = c.z - a.z
  const x = ay * bz - az * by
  const y = az * bx - ax * bz
  const z = ax * by - ay * bx
  const length = Math.hypot(x, y, z)
  return { x: x / length, y: y / length, z: z / length }
}

function outline(ctx: CanvasRenderingContext2D, points: Point[]) {
  const half = launchMarkSize / 2
  ctx.beginPath()
  for (const [index, point] of points.entries()) {
    const scale = cameraDistance / (cameraDistance - point.z)
    const x = half + point.x * scale
    const y = half + point.y * scale
    if (index === 0) ctx.moveTo(x, y)
    else ctx.lineTo(x, y)
  }
  ctx.closePath()
}

function tint(rgb: number[], strength: number): string {
  return `rgb(${rgb.map((channel) => Math.min(255, Math.round(channel * strength))).join(',')})`
}

export function drawLaunchMark(ctx: CanvasRenderingContext2D, progress: number): void {
  const density = ctx.canvas.width / launchMarkSize
  const pose = poseAt(progress)
  const rotate = camera(pose)
  ctx.setTransform(density, 0, 0, density, 0, 0)
  ctx.clearRect(0, 0, launchMarkSize, launchMarkSize)

  ctx.save()
  ctx.fillStyle = 'rgba(2, 10, 5, .27)'
  ctx.shadowColor = 'rgba(0, 5, 2, .86)'
  ctx.shadowBlur = 15 * density
  ctx.shadowOffsetX = (8 - pose.yaw * 5) * density
  ctx.shadowOffsetY = 17 * density
  for (const volume of volumes) {
    outline(ctx, volume.shadow.map(rotate))
    ctx.fill()
  }
  ctx.restore()

  const visible = volumes.flatMap(({ faces }) => faces.map(({ points, brush }) => {
    const transformed = points.map(rotate)
    const normal = normalOf(transformed)
    const first = transformed[0]
    const facing = -normal.x * first.x - normal.y * first.y + normal.z * (cameraDistance - first.z)
    const distance = transformed.reduce((sum, point) => sum + point.z, 0) / transformed.length
    return { points: transformed, normal, brush, distance, facing }
  })).filter(({ facing }) => facing > 0).sort((a, b) => a.distance - b.distance)

  ctx.lineWidth = .42
  ctx.lineJoin = 'round'
  for (const { points, normal, brush } of visible) {
    const diffuse = Math.max(0, -.44 * normal.x - .54 * normal.y + .72 * normal.z)
    if (brush === 'face') {
      const brightness = .78 + diffuse * .24
      const sheen = ctx.createLinearGradient(97 + pose.yaw * 36, 111, 185, 183)
      sheen.addColorStop(0, tint([246, 255, 202], brightness))
      sheen.addColorStop(.46, tint([223, 244, 147], brightness))
      sheen.addColorStop(1, tint([158, 196, 97], brightness))
      ctx.fillStyle = sheen
    } else {
      const base = brush === 'bevel' ? [207, 235, 136] : [121, 172, 91]
      ctx.fillStyle = tint(base, .48 + diffuse * .52)
    }
    outline(ctx, points)
    ctx.strokeStyle = ctx.fillStyle
    ctx.stroke()
    ctx.fill()
  }
}
