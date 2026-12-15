import { Capacitor, registerPlugin } from '@capacitor/core'

interface Bounds { left: number; top: number; right: number; bottom: number }
interface OcrLine extends Bounds { text: string }
export interface OcrTile { top: number; bottom: number; lines: OcrLine[] }
interface ScreenshotPlugin {
  choose(): Promise<{ cancelled?: true; tiles?: OcrTile[] }>
  cancel(): Promise<void>
}

const pluginName = 'FitnessPlanScreenshot'
const screenshotPlugin = registerPlugin<ScreenshotPlugin>(pluginName)
export const screenshotPickerAvailable = Capacitor.isNativePlatform() && Capacitor.isPluginAvailable(pluginName)

const middle = (line: Bounds) => (line.top + line.bottom) / 2
const lineHeight = (line: Bounds) => line.bottom - line.top
const keyText = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')

function sameRow(a: Bounds, b: Bounds) {
  return Math.abs(middle(a) - middle(b)) <= .55 * Math.min(lineHeight(a), lineHeight(b))
}

function sameText(a: OcrLine, b: OcrLine) {
  const intersection = Math.min(a.right, b.right) - Math.max(a.left, b.left)
  if (intersection < .6 * Math.min(a.right - a.left, b.right - b.left) || !sameRow(a, b)) return false
  const first = keyText(a.text)
  const second = keyText(b.text)
  const shortest = Math.min(first.length, second.length)
  return first === second || (shortest >= 3 && (first.includes(second) || second.includes(first)))
}

export function mergeScreenshotTiles(tiles: readonly OcrTile[]): string {
  const lines: Array<{ row: OcrLine; tile: OcrTile }> = []
  for (const tile of [...tiles].sort((a, b) => a.top - b.top)) {
    for (const row of tile.lines) {
      if (!row.text.trim() || !(row.top < row.bottom) || !(row.left < row.right)) continue
      const previous = lines.find((line) => line.tile !== tile && line.tile.bottom > tile.top
        && row.top < line.tile.bottom && sameText(line.row, row))
      if (!previous) {
        lines.push({ row, tile })
        continue
      }
      const previousCenter = middle(previous.row)
      const oldMargin = Math.min(previousCenter - previous.tile.top, previous.tile.bottom - previousCenter)
      const center = middle(row)
      const margin = Math.min(center - tile.top, tile.bottom - center)
      const difference = keyText(row.text).length - keyText(previous.row.text).length
      if (difference > 0 || (difference === 0 && margin > oldMargin)) {
        Object.assign(previous, { row, tile })
      }
    }
  }

  const rows: OcrLine[][] = []
  for (const { row } of lines.sort((a, b) => middle(a.row) - middle(b.row) || a.row.left - b.row.left)) {
    const previous = rows.at(-1)
    if (previous && sameRow(previous[0]!, row)) previous.push(row)
    else rows.push([row])
  }
  return rows.map((row) => row.sort((a, b) => a.left - b.left)
    .map((line) => line.text.trim().replace(/\s+/gu, ' ')).join('  ')).join('\n')
}

export async function chooseScreenshotText(): Promise<string | undefined> {
  const result = await screenshotPlugin.choose()
  if (result.cancelled) return
  return mergeScreenshotTiles(result.tiles ?? [])
}

export function cancelScreenshotRecognition() {
  return screenshotPlugin.cancel()
}

export function screenshotError(error: unknown) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  switch (code) {
    case 'IMAGE_TOO_LARGE': return '截图太长或文件过大。可裁成较短的图片，或粘贴训练文字。'
    case 'IMAGE_UNREADABLE': return '无法读取所选图片。请选一张已存到设备的 PNG 或 JPEG 截图。'
    case 'PICKER_UNAVAILABLE': return '系统相册暂时打不开。可以重试或粘贴训练文字。'
    case 'OCR_UNAVAILABLE': return '这台设备暂时无法识别截图。可以粘贴训练文字。'
    case 'OCR_BUSY': return '设备正在结束上一张截图的识别。请稍候再选。'
    default: return '这次没能识别截图。可以重新选择图片或粘贴文字。'
  }
}
