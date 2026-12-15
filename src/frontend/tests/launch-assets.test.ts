import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import nativeConfig from '../capacitor.config'
import { brandPalette, launchMarkSize } from '../src/core/brand'

const root = new URL('../', import.meta.url)
const resource = (relative: string) => readFile(new URL(relative, root))

function assertPngSize(png: Buffer, side: number) {
  assert.equal(png.toString('hex', 0, 8), '89504e470d0a1a0a')
  assert.equal(png.readUInt32BE(16), side)
  assert.equal(png.readUInt32BE(20), side)
}

function assertTransparentWebpSize(webp: Buffer, side: number) {
  assert.equal(webp.toString('ascii', 0, 4), 'RIFF')
  assert.equal(webp.toString('ascii', 8, 16), 'WEBPVP8X')
  assert.equal(webp[20] & 0x10, 0x10)
  assert.equal(webp.readUIntLE(24, 3) + 1, side)
  assert.equal(webp.readUIntLE(27, 3) + 1, side)
}

test('Android 和 iOS 使用与客户端相同的启动首帧', async () => {
  const [web, stroke, android, ios] = await Promise.all([
    resource('src/launch/first-frame.webp'),
    resource('src/launch/launch-stroke.webp'),
    resource('android/app/src/main/res/drawable-xxhdpi/brand_launch_frame.png'),
    resource('ios/App/App/Assets.xcassets/Splash.imageset/training-mark@3x.png'),
  ])
  assertTransparentWebpSize(web, launchMarkSize * 3)
  assertTransparentWebpSize(stroke, launchMarkSize * 1.5)
  assertPngSize(android, launchMarkSize * 3)
  assert.ok(ios.equals(android))
})

test('启动画面和安卓通知使用品牌背景与强调色', async () => {
  const [document, android, storyboard] = (await Promise.all([
    resource('index.html'),
    resource('android/app/src/main/res/values/launch_colors.xml'),
    resource('ios/App/App/Base.lproj/LaunchScreen.storyboard'),
  ])).map((file) => file.toString('utf8'))
  assert.ok(document.includes(`background: ${brandPalette.graphite};`))
  assert.ok(android.includes(`<color name="brand_launch_background">${brandPalette.graphite}</color>`))
  assert.ok(android.includes(`<color name="brand_accent">${brandPalette.orange}</color>`))
  assert.equal(nativeConfig.backgroundColor, brandPalette.graphite)
  assert.equal(nativeConfig.plugins?.LocalNotifications?.iconColor, brandPalette.orange)

  const background = storyboard.match(/<color key="backgroundColor"[^>]*>/)?.[0]
  assert.ok(background)
  const rgb = [...background.matchAll(/(?:red|green|blue)="([\d.]+)"/g)]
    .map(([, channel]) => Math.round(Number(channel) * 255).toString(16).padStart(2, '0'))
  assert.equal(`#${rgb.join('')}`.toUpperCase(), brandPalette.graphite)
})

test('桌面图标准备了安卓各密度和不透明的 iOS 1024px 版本', async () => {
  const android = 'android/app/src/main/res/'
  const densitySizes = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 }
  const legacy = Object.entries(densitySizes).flatMap(([density, side]) =>
    ['ic_launcher', 'ic_launcher_round'].map((name) => ({
      path: `${android}mipmap-${density}/${name}.png`, side,
    })),
  )
  await Promise.all(legacy.map(async ({ path, side }) => assertPngSize(await resource(path), side)))
  assertPngSize(await resource(`${android}drawable-xxxhdpi/fitness_training_mark.png`), 432)
  assertPngSize(await resource(`${android}drawable-xxxhdpi/xingqi_monochrome.png`), 432)
  assertPngSize(await resource(`${android}drawable-xxxhdpi/ic_stat_training.png`), 96)
  const ios = await resource('ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png')
  assertPngSize(ios, 1024)
  assert.equal(ios[25], 2)
})

test('行气原图和导出图标齐全，网页与下载页使用同一图标', async () => {
  const android = 'android/app/src/main/res/'
  const [source, app, download, background, normal, round] = await Promise.all([
    resource('src/assets/brand/xingqi-source.png'),
    resource('src/assets/brand/app-icon.png'),
    resource('../backend/fitness_server/downloads/assets/app-icon.png'),
    resource(`${android}values/ic_launcher_background.xml`),
    resource(`${android}mipmap-anydpi-v26/ic_launcher.xml`),
    resource(`${android}mipmap-anydpi-v26/ic_launcher_round.xml`),
  ])
  assertPngSize(source, 1254)
  assertPngSize(app, 144)
  assert.ok(app.equals(download))
  assert.ok(background.includes(brandPalette.iconPaper))
  assert.ok(normal.includes('<monochrome android:drawable="@drawable/xingqi_monochrome"'))
  assert.ok(round.equals(normal))
})
