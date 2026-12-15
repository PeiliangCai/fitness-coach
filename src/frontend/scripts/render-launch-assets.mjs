import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { crc32, deflateSync } from 'node:zlib'
import ts from 'typescript'

// Pass an installed Playwright entry point when Playwright is kept outside this project.
const playwright = process.argv[2] ? pathToFileURL(resolve(process.argv[2])).href : 'playwright'
const { chromium } = await import(playwright)
const project = fileURLToPath(new URL('../', import.meta.url))
const theme = await readFile(resolve(project, 'src/core/brand.ts'), 'utf8')
const artwork = await readFile(resolve(project, 'src/assets/brand/xingqi-source.png'))
const { outputText } = ts.transpileModule(theme, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})

const launcherSizes = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 }
const iosSize = 1024

function pngChunk(name, bytes = Buffer.alloc(0)) {
  const content = Buffer.concat([Buffer.from(name, 'ascii'), bytes])
  const length = Buffer.alloc(4)
  length.writeUInt32BE(bytes.length)
  const check = Buffer.alloc(4)
  check.writeUInt32BE(crc32(content))
  return Buffer.concat([length, content, check])
}

function opaquePng(rgba, size) {
  // Canvas can still encode an alpha channel with an opaque context. iOS app icons require RGB.
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header[8] = 8
  header[9] = 2

  const rowBytes = size * 3 + 1
  const rows = Buffer.alloc(rowBytes * size)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const input = (y * size + x) * 4
      const output = y * rowBytes + 1 + x * 3
      if (rgba[input + 3] !== 255) throw new Error('iOS app icon contains a transparent pixel')
      rows[output] = rgba[input]
      rows[output + 1] = rgba[input + 1]
      rows[output + 2] = rgba[input + 2]
    }
  }

  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    pngChunk('IHDR', header),
    pngChunk('sRGB', Buffer.of(0)),
    pngChunk('IDAT', deflateSync(rows)),
    pngChunk('IEND'),
  ])
}

const browser = await chromium.launch({ headless: true })
try {
  const page = await browser.newPage()
  const encoded = await page.evaluate(async ({ script, artworkUrl, sizes, squareSize }) => {
    const { brandPalette, launchMarkSize } = new Function(`const exports = {}; ${script}; return exports;`)()
    const source = new Image()
    source.src = artworkUrl
    await source.decode()

    const png = (canvas) => canvas.toDataURL('image/png').split(',')[1]
    const webp = (canvas) => canvas.toDataURL('image/webp', .95).split(',')[1]
    const createCanvas = (size) => {
      const canvas = document.createElement('canvas')
      canvas.width = canvas.height = size
      return canvas
    }

    function artworkLayers() {
      const size = source.naturalWidth
      const pigment = createCanvas(size)
      const monochrome = createCanvas(size)
      const gold = createCanvas(size)
      const context = pigment.getContext('2d')
      context.drawImage(source, 0, 0)
      const pixels = context.getImageData(0, 0, size, size)
      const mask = context.createImageData(size, size)
      const stroke = context.createImageData(size, size)
      const paper = brandPalette.iconPaper.slice(1).match(/../g).map(color => Number.parseInt(color, 16))
      const clamp = value => Math.max(0, Math.min(1, value))

      for (let index = 0; index < pixels.data.length; index += 4) {
        const red = pixels.data[index]
        const green = pixels.data[index + 1]
        const blue = pixels.data[index + 2]
        // Remove the paper grain so Android can mask and tint the actual brushwork.
        const opacity = clamp((paper[2] - blue - 17) / 107)
        pixels.data[index + 3] = 255 * opacity
        if (opacity) {
          for (let channel = 0; channel < 3; channel++) {
            pixels.data[index + channel] = (pixels.data[index + channel] - paper[channel] * (1 - opacity)) / opacity
            mask.data[index + channel] = 255
          }
          mask.data[index + 3] = 255 * Math.min(1, opacity * 1.25)
        }
        stroke.data[index] = stroke.data[index + 1] = stroke.data[index + 2] = 255
        stroke.data[index + 3] = 255 * clamp(Math.min((red - green - 28) / 25, (green - blue - 34) / 28))
      }
      context.putImageData(pixels, 0, 0)
      monochrome.getContext('2d').putImageData(mask, 0, 0)
      gold.getContext('2d').putImageData(stroke, 0, 0)
      return { pigment, monochrome, gold }
    }

    function drawCentered(ctx, image, side, rounded = false) {
      const edge = (ctx.canvas.width - side) / 2
      ctx.imageSmoothingQuality = 'high'
      if (rounded) {
        ctx.beginPath()
        ctx.roundRect(edge, edge, side, side, side * .19)
        ctx.clip()
      }
      ctx.drawImage(image, edge, edge, side, side)
    }

    const { pigment, monochrome, gold } = artworkLayers()
    const firstFrame = createCanvas(launchMarkSize * 3)
    // The rounded paper tile fits inside the 192 dp Android splash mask.
    drawCentered(firstFrame.getContext('2d'), source, 144 * 3, true)
    const first = png(firstFrame)
    const launchStroke = createCanvas(launchMarkSize * 1.5)
    drawCentered(launchStroke.getContext('2d'), gold, 144 * 1.5)

    function launcher(size, kind) {
      const canvas = createCanvas(size)
      const ctx = canvas.getContext('2d')
      if (kind === 'round') {
        ctx.beginPath()
        ctx.arc(size / 2, size / 2, size / 2, 0, Math.PI * 2)
        ctx.clip()
        ctx.fillStyle = brandPalette.iconPaper
        ctx.fillRect(0, 0, size, size)
        drawCentered(ctx, pigment, size * .82)
      } else {
        drawCentered(ctx, source, size, true)
      }
      return canvas
    }

    const launcherPngs = Object.entries(sizes).flatMap(([density, size]) => [
      [`android/app/src/main/res/mipmap-${density}/ic_launcher.png`, png(launcher(size, 'legacy'))],
      [`android/app/src/main/res/mipmap-${density}/ic_launcher_round.png`, png(launcher(size, 'round'))],
    ])
    const foreground = createCanvas(432)
    const themed = createCanvas(432)
    // A 57 dp source square keeps the outstretched hand and foot within the 66 dp safe circle.
    drawCentered(foreground.getContext('2d'), pigment, 57 * 4)
    drawCentered(themed.getContext('2d'), monochrome, 57 * 4)
    const notification = createCanvas(96)
    drawCentered(notification.getContext('2d'), monochrome, 96)
    const webIcon = png(launcher(144, 'legacy'))
    const square = createCanvas(squareSize)
    const ios = square.getContext('2d', { alpha: false })
    drawCentered(ios, source, squareSize)
    const rgba = ios.getImageData(0, 0, squareSize, squareSize).data
    const parts = []
    for (let offset = 0; offset < rgba.length; offset += 32_768) {
      parts.push(String.fromCharCode(...rgba.subarray(offset, offset + 32_768)))
    }
    return {
      iosPixels: btoa(parts.join('')),
      images: [
        ['src/launch/first-frame.webp', webp(firstFrame)],
        ['src/launch/launch-stroke.webp', webp(launchStroke)],
        ['src/assets/brand/app-icon.png', webIcon],
        ['../backend/fitness_server/downloads/assets/app-icon.png', webIcon],
        ['android/app/src/main/res/drawable-xxhdpi/brand_launch_frame.png', first],
        ['ios/App/App/Assets.xcassets/Splash.imageset/training-mark@3x.png', first],
        ['android/app/src/main/res/drawable-xxxhdpi/fitness_training_mark.png', png(foreground)],
        ['android/app/src/main/res/drawable-xxxhdpi/xingqi_monochrome.png', png(themed)],
        ['android/app/src/main/res/drawable-xxxhdpi/ic_stat_training.png', png(notification)],
        ...launcherPngs,
      ],
    }
  }, { script: outputText, artworkUrl: `data:image/png;base64,${artwork.toString('base64')}`,
    sizes: launcherSizes, squareSize: iosSize })
  const files = encoded.images.map(([path, base64]) => [path, Buffer.from(base64, 'base64')])
  files.push([
    'ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png',
    opaquePng(Buffer.from(encoded.iosPixels, 'base64'), iosSize),
  ])
  for (const [relative, bytes] of files) {
    const target = resolve(project, relative)
    await mkdir(dirname(target), { recursive: true })
    await writeFile(target, bytes)
  }
} finally {
  await browser.close()
}
